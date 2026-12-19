param([object]$WebhookData)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
function ConvertTo-SpotBase64([byte[]]$Bytes){
    [Convert]::ToBase64String($Bytes).TrimEnd('=').Replace('+','-').Replace('/','_')
}
function Get-SpotSignature([byte[]]$Bytes, [string]$Secret){
    $hmac=New-Object System.Security.Cryptography.HMACSHA256
    $hmac.Key=[Text.Encoding]::UTF8.GetBytes($Secret)
    $hash=$hmac.ComputeHash($Bytes)
    $hmac.Dispose()
    'sha256='+[BitConverter]::ToString($hash).Replace('-','').ToLowerInvariant()
}
function Get-SpotGitHubHeaders {
    $now=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $header=ConvertTo-SpotBase64 ([Text.Encoding]::UTF8.GetBytes('{"alg":"RS256","typ":"JWT"}'))
    $payload=@{iat=($now-60);exp=($now+540);iss='6244782'} | ConvertTo-Json -Compress
    $message=$header+'.'+(ConvertTo-SpotBase64 ([Text.Encoding]::UTF8.GetBytes($payload)))
    $rsa=New-Object System.Security.Cryptography.RSACryptoServiceProvider
    $rsa.PersistKeyInCsp=$false
    $rsa.FromXmlString((Get-AutomationVariable -Name 'SpotPrivateKey'))
    $signature=ConvertTo-SpotBase64 ($rsa.SignData([Text.Encoding]::UTF8.GetBytes($message),'SHA256'))
    $rsa.Dispose()
    $installation=Get-AutomationVariable -Name 'SpotInstallation'
    $body=@{repository_ids=@($script:repoId);permissions=@{administration='write';actions='read';contents='read'}}|ConvertTo-Json -Depth 4 -Compress
    $token=Invoke-RestMethod -Method Post -Uri "https://api.github.com/app/installations/$installation/access_tokens" -Headers @{Authorization="Bearer $message.$signature"} -Body $body -ContentType 'application/json' -UserAgent 'Omni-Spot'
    @{Authorization="Bearer $($token.token)"}
}
function Get-SpotAzureHeaders {
    $client=Get-AutomationVariable -Name 'SpotClient'
    $url=$env:IDENTITY_ENDPOINT+"?resource=https://management.azure.com/&client_id=$client"
    $response=Invoke-RestMethod -Uri $url -Headers @{'X-IDENTITY-HEADER'=$env:IDENTITY_HEADER;Metadata='True'}
    if(!$response.access_token){throw 'Azure login failed'}
    @{Authorization="Bearer $($response.access_token)"}
}
function Invoke-SpotArm($Path,$Method='GET',$Payload=$null){
    $argsArm=@{Uri=$script:base+$Path;Method=$Method;Headers=$script:arm;TimeoutSec=65}
    if($null -ne $Payload){
        $argsArm.ContentType='application/json'
        $argsArm.Body=[Text.Encoding]::UTF8.GetBytes(($Payload | ConvertTo-Json -Depth 60 -Compress))
    }
    try {Invoke-RestMethod @argsArm}
    catch {
        if($Method -eq 'POST' -and $Path -like '*/validate?*'){
            $details=$_.ErrorDetails.Message
            if(!$details -and $_.Exception.Response){
                $reader=New-Object IO.StreamReader($_.Exception.Response.GetResponseStream())
                try{$details=$reader.ReadToEnd()}finally{$reader.Dispose()}
            }
            if($details){
                $failure=($details | ConvertFrom-Json).error
                if($failure){return @{error=$failure}}
            }
        }
        if($_.Exception.Response.StatusCode.value__ -eq 404 -and $Method -eq 'GET'){return}
        $status=$_.Exception.Response.StatusCode.value__
        throw "Azure $Method $Path failed $status"
    }
}
function Get-SpotRunner {
    for($page=1;;$page++){
        $list=Invoke-RestMethod -Uri "$script:api/actions/runners?per_page=100&page=$page" -Headers $script:gh -UserAgent 'Omni-Spot' -TimeoutSec 30
        if($null -eq $list.total_count){throw 'Runner inventory unavailable'}
        $found=$list.runners|Where-Object name -eq $script:name
        if($found){return $found}
        if($page*100 -ge $list.total_count){return}
    }
}
function Remove-SpotResources {
    $paths=@(
        "Microsoft.Compute/virtualMachines/$script:name`?api-version=2024-07-01",
        "Microsoft.Network/networkInterfaces/$script:name-nic?api-version=2024-05-01",
        "Microsoft.Network/publicIPAddresses/$script:name-ip?api-version=2024-05-01",
        "Microsoft.Compute/disks/$script:name-os?api-version=2024-03-02",
        "Microsoft.Network/virtualNetworks/$script:name-vnet?api-version=2024-05-01",
        "Microsoft.Network/networkSecurityGroups/$script:name-nsg?api-version=2024-05-01"
    )
    foreach($path in $paths){
        for($i=0;$i -lt 18;$i++){
            try{
                $existing=Invoke-SpotArm $path
                if(!$existing){break}
                if($existing.tags.run -cne $script:name -or $existing.tags.purpose -cne 'omniwright-spot'){
                    if($path -notlike 'Microsoft.Compute/disks/*' -or $existing.managedBy){throw 'Unexpected ownership'}
                    # An OS disk may lack inherited tags. Require an exact deployment operation.
                    $ops=Invoke-SpotArm "Microsoft.Resources/deployments/$script:name/operations?api-version=2022-09-01"
                    if($existing.id -notin $ops.value.properties.targetResource.id){throw 'Unverified disk ownership'}
                }
                if($i%4 -eq 0){Invoke-SpotArm $path DELETE | Out-Null}
            }catch {if($i -eq 17){Write-Warning "Check $path"}}
            Start-Sleep -Seconds 5
        }
    }
    $left=@($paths|Where-Object {Invoke-SpotArm $_})
    if($left.Count){throw "Leftover resources for $script:name"}
    Write-Output "Verified cleanup $script:name"
}
# QUEUE_FUNCTIONS
$repos=@{'Omniwright-Windows'=1496156645;'Omniwright-Linux'=1499642890;'Omniwright-Code'=1496156728;'Omniwright-UIUX'=1496156798;'Omniwright-Image'=1496156883;'Omniwright-Video'=1496156958}
$sdkRepos=@{'Omniwright-SDK-Rust'=1502904752;'Omniwright-SDK-Python'=1502904809;'Omniwright-SDK-TypeScript'=1502904857;'Omniwright-SDK-Java'=1502904908}
$repos += $sdkRepos
function Receive-SpotEvent {
if(!$WebhookData){throw 'Expected a signed workflow job event'}
if($WebhookData -is [string]){$WebhookData=$WebhookData|ConvertFrom-Json}
$body=[string]$WebhookData.RequestBody
$actual=[string]$WebhookData.RequestHeader.'X-Hub-Signature-256'
if($actual -cnotmatch '^sha256=[a-f0-9]{64}$'){throw 'Missing signature'}
$linuxHook=$WebhookData.WebhookName -ceq 'SpotLinuxJobs'
$sdkHook=$WebhookData.WebhookName -ceq 'SpotSdkJobs'
$keyName=if($sdkHook){'SpotSdkWebhookKey'}elseif($linuxHook){'SpotLinuxWebhookKey'}else{'SpotWebhookKey'}
$expected=Get-SpotSignature ([Text.Encoding]::UTF8.GetBytes($body)) (Get-AutomationVariable -Name $keyName)
$diff=0
for($i=0;$i -lt $expected.Length;$i++){$diff=$diff -bor ([int]$actual[$i] -bxor [int]$expected[$i])}
if($diff){throw 'Signature mismatch'}
$event=$body|ConvertFrom-Json
$repo=$event.repository.name
if($linuxHook -ne ($repo -ceq 'Omniwright-Linux')){throw 'Unexpected repository'}
if($sdkHook -ne $sdkRepos.ContainsKey($repo)){throw 'Unexpected repository'}
$script:repoId=$repos[$repo]
if(!$script:repoId -or $script:repoId -ne $event.repository.id -or $event.repository.full_name -cne "Omni-Wright/$repo"){throw 'Unexpected repository'}
$script:api="https://api.github.com/repos/Omni-Wright/$repo"
if($event.action -eq 'check' -or $event.zen){
    $script:gh=Get-SpotGitHubHeaders
    $script:arm=Get-SpotAzureHeaders
    $null=Get-SpotRunner
    $null=Invoke-SpotArm 'Microsoft.Compute/virtualMachines?api-version=2024-07-01'
    Write-Output 'Verified webhook, GitHub and Azure identity'
    return
}
if($event.action -ne 'queued'){return}
$j=$event.workflow_job
if($j.head_branch -cne 'main' -or $j.status -ne 'queued'){return}
$label="omni-spot-$($j.run_id)-$($j.run_attempt)"
if($label -cnotmatch '^omni-spot-[1-9]\d*-[1-9]\d*$' -or $label -cnotin $j.labels){return}
if([Math]::Abs(([DateTimeOffset]::UtcNow-[DateTimeOffset]::Parse($j.created_at)).TotalMinutes) -gt 12){throw 'Expired event'}
$script:name='ow'+[string]$j.id
if($script:name -cnotmatch '^ow[1-9]\d{9,12}$'){throw 'Unexpected job ID'}
if($j.head_sha -cnotmatch '^[a-f0-9]{40}$'){throw 'Invalid source revision'}
Add-SpotWork (New-SpotEntry $repo $j)
$script:admitted=$true
}
function Invoke-SpotBuild($Item) {
$name=$script:name
$repo=$Item.repo
$windows=$repo -ceq 'Omniwright-Windows'
$label="omni-spot-$($Item.run)-$($Item.attempt)"
$deployment="Microsoft.Resources/deployments/$name`?api-version=2022-09-01"
if(Invoke-SpotArm $deployment){Write-Output 'Duplicate delivery';return}
$deadline=[DateTimeOffset]::FromUnixTimeSeconds($Item.started).UtcDateTime.AddMinutes(56)
$size=Get-AutomationVariable -Name 'SpotSize'
$platform=if($windows){'win'}else{'linux'}
$template=([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('VM_TEMPLATE'))|ConvertFrom-Json)
$controller=$Item.controller
$payload=@{properties=@{mode='Incremental';template=$template;parameters=@{controller=@{value=$controller};name=@{value=$name};adminPassword=@{value=('Ow!9'+[guid]::NewGuid().ToString('N'))};windows=@{value=$windows};size=@{value=$size}}}}
if($size -eq 'Standard_D4as_v7'){
    # Four physical cores with an ephemeral NVMe OS disk for Windows builds.
    if($windows){
        $size='Standard_F4ads_v7'
        $payload.properties.parameters.size.value=$size
    }
    # Validate without creating resources. Do not downgrade when an approved quota is busy.
    $check=Invoke-SpotArm ($deployment.Replace('?', '/validate?')) POST $payload
    if($windows -and $check.error -and (@($check.error.code) + @($check.error.details.code)) -match '^(SkuNotAvailable|AllocationFailed|ZonalAllocationFailed)$'){
        $size='Standard_D4as_v7'
        $payload.properties.parameters.size.value=$size
        $check=Invoke-SpotArm ($deployment.Replace('?', '/validate?')) POST $payload
    }
    if($check.error){
        $lowQuota=@($check.error)+@($check.error.details) | Where-Object {
            $_.code -eq 'QuotaExceeded' -and $_.message -match 'LowPriorityCores' -and
            $_.message -match 'Current Limit:\s*3\b' -and $_.message -match 'Current Usage:\s*0\b'
        }
        if(!$lowQuota){throw "Spot validation failed $($check.error.code)"}
        $size='Standard_E2as_v5'
        $payload.properties.parameters.size.value=$size
        Write-Output 'East US Spot quota still 3. Using the existing two-core size until approval.'
    }
    if(Invoke-SpotArm $deployment){Write-Output 'Duplicate delivery';return}
}
Write-Output "Provisioning $name $size $platform for $repo"
# Duplicate queued deliveries can both pass the initial GET. Only the owner
# recorded by ARM may register the runner or remove its resources.
$owned=$false
$submitted=$false
try {
    try {
        $null=Invoke-SpotArm $deployment PUT $payload
        $submitted=$true
    }catch {
        $current=Invoke-SpotArm $deployment
        if(!$current){throw}
        if($current.properties.parameters.controller.value -ne $controller){Write-Output 'Concurrent delivery';return}
    }
    for($i=0;$i -lt 55;$i++){
        Start-Sleep -Seconds 8
        $current=Invoke-SpotArm $deployment
        if(!$current){continue}
        $owned=$current.properties.parameters.controller.value -eq $controller
        if(!$owned){Write-Output 'Concurrent delivery';return}
        $state=$current.properties.provisioningState
        if($state -eq 'Succeeded'){break}
        if($state -in 'Failed','Canceled'){throw "Spot deployment $state"}
    }
    if($state -ne 'Succeeded'){throw 'Spot deployment timed out'}
    $asset=(Invoke-RestMethod 'https://api.github.com/repos/actions/runner/releases/latest' -UserAgent 'Omni-Spot').assets | Where-Object {$_.name -match "^actions-runner-$platform-x64-[0-9.]+\.(zip|tar\.gz)$"} | Select-Object -First 1
    if($asset.digest -notmatch '^sha256:[a-f0-9]{64}$'){throw 'Runner checksum unavailable'}
    $request=@{name=$name;runner_group_id=1;labels=@('self-hosted',$label);work_folder='_work'}|ConvertTo-Json -Compress
    $config=(Invoke-RestMethod "$script:api/actions/runners/generate-jitconfig" -Method Post -Headers $script:gh -Body $request -ContentType application/json -UserAgent 'Omni-Spot').encoded_jit_config
    if(!$config){throw 'Missing one-job runner configuration'}
    $encoded=if($windows){'WINDOWS_START'}else{'LINUX_START'}
    $source=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded))
    $command=@{location='eastus';properties=@{source=@{script=$source};asyncExecution=$true;timeoutInSeconds=900;parameters=@(@{name='download';value=$asset.browser_download_url},@{name='digest';value=$asset.digest.Substring(7)});protectedParameters=@(@{name='jit';value=$config})}}
    $null=Invoke-SpotArm "Microsoft.Compute/virtualMachines/$name/runCommands/bootstrap?api-version=2024-07-01" PUT $command
    Write-Output 'Submitted bootstrap'
    Set-SpotStage $Item 'running'
    $online=$false
    $refresh=[DateTime]::UtcNow.AddMinutes(40)
    $startup=[DateTime]::UtcNow.AddMinutes(10)
    while([DateTime]::UtcNow -lt $deadline){
        Start-Sleep -Seconds 20
        if([DateTime]::UtcNow -gt $refresh){
            $script:gh=Get-SpotGitHubHeaders
            $script:arm=Get-SpotAzureHeaders
            $refresh=[DateTime]::UtcNow.AddMinutes(40)
        }
        if((Get-SpotJob $Item).status -eq 'completed'){break}
        $runner=Get-SpotRunner
        if(!$runner){Write-Output 'One-job registration removed';break}
        if($runner.status -eq 'online' -and !$online){$online=$true;Write-Output 'Runner connected'}
        if(!$online -and [DateTime]::UtcNow -gt $startup){throw 'Runner did not connect'}
        if($online -and $runner.status -eq 'offline'){break}
    }
    if([DateTime]::UtcNow -ge $deadline){throw 'Spot deadline reached'}
}finally{
    if($owned -or $submitted){
        for($attempt=1;$attempt -le 4;$attempt++){
            try{
                $current=Invoke-SpotArm $deployment
                if($current){$owned=$current.properties.parameters.controller.value -eq $controller;break}
            }catch{if($attempt -eq 4){throw}}
            Start-Sleep -Seconds 5
        }
    }
    if($owned){Set-SpotStage $Item 'cleanup'}
}
}
function Confirm-SpotCleanup($Item) {
    $current=Invoke-SpotArm "Microsoft.Resources/deployments/$script:name`?api-version=2022-09-01"
    if($current){
        if($current.properties.parameters.controller.value -ne $Item.controller){throw 'Unexpected deployment owner'}
        if($current.properties.provisioningState -notin 'Succeeded','Failed','Canceled'){throw 'Waiting for ARM deployment to settle'}
        Remove-SpotResources
    }
    Select-SpotRepo $Item
    $runner=Wait-SpotRunnerIdle $Item
    if($runner){
        if(!$current){throw 'Unverified registration owner'}
        Invoke-RestMethod "$script:api/actions/runners/$($runner.id)" -Method Delete -Headers $script:gh -UserAgent 'Omni-Spot' -TimeoutSec 30 | Out-Null
        if(Get-SpotRunner){throw 'Runner still registered'}
    }
    Assert-SpotEmpty
}
function Assert-SpotEmpty {
    $subscription=Get-AutomationVariable -Name 'SpotSubscription'
    $uri="https://management.azure.com/subscriptions/$subscription/resourceGroups/omniwright-spot/resources?api-version=2021-04-01"
    $inventory=Invoke-RestMethod -Uri $uri -Headers $script:arm -TimeoutSec 30
    if($null -eq $inventory.value -or $inventory.nextLink -or $inventory.value.Count){throw 'Spot group is not verified empty'}
}
$script:base="https://management.azure.com/subscriptions/$(Get-AutomationVariable -Name 'SpotSubscription')/resourceGroups/omniwright-spot/providers/"
if($WebhookData){
    $script:admitted=$false
    Receive-SpotEvent
    if(!$script:admitted){return}
}
elseif(!$PSPrivateMetadata.JobId){throw 'Expected Automation watchdog or signed webhook'}
$owner=[string]$PSPrivateMetadata.JobId
if($owner -notmatch '^[a-f0-9-]{36}$'){throw 'Missing controller job ID'}
$stop=[DateTime]::UtcNow.AddMinutes(90)
$reconcile=!$WebhookData
while([DateTime]::UtcNow -lt $stop){
    if($reconcile){Sync-SpotAdmissions;$reconcile=$false}
    $item=Claim-SpotWork $owner
    if(!$item){
        $snapshot=(Invoke-QueueStorage).data
        if($snapshot.active){Write-Output 'Another controller owns the slot';break}
        $script:arm=Get-SpotAzureHeaders
        Assert-SpotEmpty
        Write-Output "Verified idle queue and empty Spot inventory, pending $($snapshot.pending.Count)"
        break
    }
    if($item.stage -eq 'cancelled'){Set-SpotStage $item 'cancelled' -Complete;continue}
    $script:arm=Get-SpotAzureHeaders
    $script:name="ow$($item.id)"
    if($script:name -cnotmatch '^ow[1-9]\d{9,12}$'){throw 'Invalid queued job'}
    if($item.stage -eq 'provision'){
        Assert-SpotEmpty
        try{
            Select-SpotRepo $item
            if((Get-SpotJob $item).status -eq 'queued'){Invoke-SpotBuild $item}
        }catch{
            Write-Warning "Build controller failed for $($item.repo) $($item.id) at line $($_.InvocationInfo.ScriptLineNumber)"
        }
    }
    Set-SpotStage $item 'cleanup'
    $script:arm=Get-SpotAzureHeaders
    Confirm-SpotCleanup $item
    $result=Get-SpotOutcome $item
    Set-SpotStage $item $result -Complete
    $reconcile=$true
    Write-Output "Verified slot release $($item.repo) $($item.id) $result"
}
