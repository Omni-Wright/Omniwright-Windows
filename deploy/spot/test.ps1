# Exercise the webhook admission checks locally without network or Azure credentials.
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/queue.ps1"
$testSecret = 'fixture'
function Get-AutomationVariable($Name) {
    if ($Name -eq 'SpotWebhookKey') { return $testSecret }
    if ($Name -eq 'SpotLinuxWebhookKey') { return 'linux-fixture' }
    if ($Name -eq 'SpotSdkWebhookKey') { return 'sdk-fixture' }
    if ($Name -eq 'SpotSize') { return 'Standard_D4as_v7' }
    if ($Name -eq 'SpotSubscription') { return 'fake-subscription' }
    if ($Name -eq 'SpotPrivateKey') { throw 'Reached authentication' }
    throw "Unexpected variable $Name"
}
function Add-SpotWork {throw 'Reached admission'}
function Invoke-RestMethod { throw 'Unexpected network request' }
function Test-Delivery($Case, $Expected, $Mutate, [switch]$Tamper, [switch]$LinuxHook, [switch]$SdkHook) {
    $event = @{
        action='queued'
        repository=@{id=1496156728;name='Omniwright-Code';full_name='Omni-Wright/Omniwright-Code'}
        workflow_job=@{
            head_sha=('a'*40);id=153228368663;run_id=42;run_attempt=1;labels=@('self-hosted','omni-spot-42-1')
            head_branch='main';status='queued';created_at=[DateTimeOffset]::UtcNow.ToString('o')
        }
    }
    & $Mutate $event
    $body = $event | ConvertTo-Json -Depth 6 -Compress
    $mac = New-Object System.Security.Cryptography.HMACSHA256
    $secret = if ($SdkHook) {'sdk-fixture'} elseif ($LinuxHook) {'linux-fixture'} else {$testSecret}
    $webhook = if ($SdkHook) {'SpotSdkJobs'} elseif ($LinuxHook) {'SpotLinuxJobs'} else {'SpotJobs'}
    $mac.Key = [Text.Encoding]::UTF8.GetBytes($secret)
    $sig = -join ($mac.ComputeHash([Text.Encoding]::UTF8.GetBytes($body)) | ForEach-Object { $_.ToString('x2') })
    $mac.Dispose()
    if ($Tamper) { $body += ' ' }
    $actual = 'Ignored'
    try {
        & "$PSScriptRoot/runner.ps1" -WebhookData @{WebhookName=$webhook;RequestBody=$body;RequestHeader=@{'X-Hub-Signature-256'="sha256=$sig"}}
    } catch { if ($_.Exception.Message -ne 'Missing controller job ID') { $actual = $_.Exception.Message } }
    if ($actual -ne $Expected) { throw "$Case failed, expected $Expected, got $actual" }
    Write-Output "PASS $Case"
}
Test-Delivery 'tamper' 'Signature mismatch' {} -Tamper
Test-Delivery 'repository' 'Unexpected repository' {param($e) $e.repository.id = 1}
Test-Delivery 'wrong owner' 'Unexpected repository' {param($e) $e.repository.full_name = 'other/Omniwright-Code'}
Test-Delivery 'completed' 'Ignored' {param($e) $e.action = 'completed'}
Test-Delivery 'non-main' 'Ignored' {param($e) $e.workflow_job.head_branch = 'topic'}
Test-Delivery 'label mismatch' 'Ignored' {param($e) $e.workflow_job.run_attempt = 2}
Test-Delivery 'expired' 'Expired event' {param($e) $e.workflow_job.created_at = [DateTimeOffset]::UtcNow.AddHours(-1).ToString('o')}
Test-Delivery 'linux' 'Reached admission' {}
$sdkEvent={param($e) $e.repository=@{id=1502904752;name='Omniwright-SDK-Rust';full_name='Omni-Wright/Omniwright-SDK-Rust'}}
Test-Delivery 'SDK' 'Reached admission' $sdkEvent -SdkHook
Test-Delivery 'SDK via wrong webhook' 'Unexpected repository' $sdkEvent
Test-Delivery 'other repo via SDK webhook' 'Unexpected repository' {} -SdkHook
Test-Delivery 'cross-repository hook' 'Unexpected repository' {} -LinuxHook
Test-Delivery 'Ubuntu host' 'Reached admission' {param($e) $e.repository=@{id=1499642890;name='Omniwright-Linux';full_name='Omni-Wright/Omniwright-Linux'}} -LinuxHook
Test-Delivery 'windows' 'Reached admission' {param($e) $e.repository=@{id=1496156645;name='Omniwright-Windows';full_name='Omni-Wright/Omniwright-Windows'}}


# Run the actual deployment and cleanup block against an in-memory ARM response.
$source = Get-Content "$PSScriptRoot/runner.ps1" -Raw
$start = $source.IndexOf('$deployment="Microsoft.Resources/')
$end = $source.LastIndexOf('}', $source.IndexOf('function Confirm-SpotCleanup'))
if ($start -lt 0 -or $end -le $start) { throw 'Cannot locate the deployment fixture' }
$lifecycle = [scriptblock]::Create($source.Substring($start, $end - $start).Replace('VM_TEMPLATE','e30='))
function Test-Owner($Scenario, $ExpectedCleanup, $Windows=$true) {
    $item=@{controller='ours';started=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds()}
    $stateFixture = @{current=$null;cleanups=0}
    $name = 'ow153228368663'
    function Start-Sleep {}
    function Get-SpotAzureHeaders { @{} }
    function Get-SpotRunner {}
    function Set-SpotStage { $stateFixture.cleanups++ }
    function Invoke-SpotArm($Path,$Method='GET',$Payload) {
        if ($Method -eq 'POST') {
            $expected=if($Windows -and !$stateFixture.fallback){'Standard_F4ads_v7'}else{'Standard_D4as_v7'}
            if ($Path -notmatch '/validate[?]' -or $Payload.properties.parameters.size.value -ne $expected){throw 'Incorrect preflight'}
            if($Scenario -eq 'capacity' -and !$stateFixture.fallback){
                $stateFixture.fallback=$true
                return @{error=@{code='InvalidTemplateDeployment';details=@(@{code='SkuNotAvailable'})}}
            }
            if($Scenario -eq 'waiting' -or $Scenario -eq 'busy'){
                $quota = if($Scenario -eq 'waiting'){'Current Limit: 3, Current Usage: 0'}else{'Current Limit: 4, Current Usage: 4'}
                return @{error=@{code='InvalidTemplateDeployment';details=@(@{code='QuotaExceeded';message="LowPriorityCores $quota"})}}
            }
            return @{}
        }
        if ($Method -eq 'PUT') {
            $expected = if($Scenario -eq 'waiting'){'Standard_E2as_v5'}elseif($Windows -and !$stateFixture.fallback){'Standard_F4ads_v7'}else{'Standard_D4as_v7'}
            if($Scenario -eq 'busy' -or $Payload.properties.parameters.size.value -ne $expected -or $Payload.properties.parameters.windows.value -ne $Windows){throw 'Unexpected VM request'}
            $owner = $Payload.properties.parameters.controller.value
            if ($Scenario -in 'conflict','superseded') { $owner = 'another-controller' }
            $stateFixture.current = @{properties=@{parameters=@{controller=@{value=$owner}};provisioningState='Failed'}}
            if ($Scenario -eq 'conflict') { throw '409' }
        }
        $stateFixture.current
    }
    try {
        $output = & $lifecycle
        if ($Scenario -eq 'owner' -or $output -notcontains 'Concurrent delivery') { throw "Unexpected outcome $Scenario" }
    } catch {
        if ($Scenario -eq 'busy') {
            if ($_.Exception.Message -ne 'Spot validation failed InvalidTemplateDeployment'){throw}
        } elseif ($Scenario -notin 'waiting','owner','capacity' -or $_.Exception.Message -ne 'Spot deployment Failed') { throw }
    }
    if ($stateFixture.cleanups -ne $ExpectedCleanup) { throw "Incorrect cleanup $Scenario" }
    Write-Output "PASS $Scenario"
}
Test-Owner 'conflict' 0
Test-Owner 'superseded' 0
Test-Owner 'busy' 0
Test-Owner 'capacity' 1
foreach($platform in $true,$false){
    Test-Owner 'owner' 1 $platform
    Test-Owner 'waiting' 1 $platform
}
