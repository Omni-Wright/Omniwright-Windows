# One private blob holds the pending jobs, active owner and recent outcomes.
# Each mutation, including admission and verified release, is conditional on its ETag.
function Invoke-QueueStorage($Snapshot, $State) {
    $account=Get-AutomationVariable -Name 'SpotQueueAccount'
    if($account -cnotmatch '^[a-z0-9]{3,24}$'){throw 'Invalid queue account'}
    $client=Get-AutomationVariable -Name 'SpotClient'
    $identity=Invoke-RestMethod -Uri ($env:IDENTITY_ENDPOINT+"?resource=https://storage.azure.com/&client_id=$client") -Headers @{'X-IDENTITY-HEADER'=$env:IDENTITY_HEADER;Metadata='True'} -TimeoutSec 20
    if(!$identity.access_token){throw 'Storage identity unavailable'}
    $headers=@{Authorization="Bearer $($identity.access_token)";'x-ms-version'='2023-11-03';'x-ms-date'=[DateTime]::UtcNow.ToString('R')}
    $request=@{Uri="https://$account.blob.core.windows.net/spot/queue.json";Headers=$headers;UseBasicParsing=$true;TimeoutSec=30;MaximumRedirection=0}
    if($State){
        $headers['If-Match']=$Snapshot.etag
        $headers['x-ms-blob-type']='BlockBlob'
        $request.Method='PUT'
        $request.ContentType='application/json; charset=utf-8'
        $request.Body=[Text.Encoding]::UTF8.GetBytes(($State|ConvertTo-Json -Depth 12 -Compress))
    }
    try{$response=Invoke-WebRequest @request}
    catch{
        if($State -and [int]$_.Exception.Response.StatusCode -eq 412){return $false}
        throw
    }
    if($State){return $true}
    $data=$response.Content|ConvertFrom-Json
    if(!$response.Headers.ETag -or $data.schema -ne 1 -or $data.pending -isnot [array] -or $data.history -isnot [array] -or !($data.PSObject.Properties['active'])){throw 'Invalid queue snapshot'}
    @{etag=[string]$response.Headers.ETag;data=$data}
}

function Add-SpotWork($Item) {
    for($i=0;$i -lt 20;$i++){
        $snapshot=Invoke-QueueStorage
        $q=$snapshot.data
        if($Item.id -in (@($q.pending.id)+@($q.active.id)+@($q.history.id))){return}
        $q.pending=@($q.pending)+@($Item)
        if(Invoke-QueueStorage $snapshot $q){return}
        Start-Sleep -Milliseconds (Get-Random -Minimum 50 -Maximum 500)
    }
    throw 'Queue admission contention'
}
function Claim-SpotWork($Owner) {
    for($i=0;$i -lt 20;$i++){
        $snapshot=Invoke-QueueStorage
        $q=$snapshot.data
        if($q.active){
            if($q.active.owner -eq $Owner){return $q.active}
            # Age alone cannot fence a controller. Only take over cleanup after a terminal job.
            if(!(Test-ControllerStopped $q.active.owner)){return}
            $q.active.owner=$Owner
            $q.active.stage='recovery'
        }else{
            $choice=$null
            foreach($entry in $q.pending){
                try{$stage=Get-SpotEligibility $entry}
                catch{Write-Warning "Eligibility unavailable for $($entry.repo) $($entry.id)";continue}
                if($stage -in 'provision','cancelled'){$choice=$entry;break}
            }
            if(!$choice){return}
            $q.pending=@($q.pending|Where-Object id -ne $choice.id)
            $choice.stage=$stage
            $choice.owner=$Owner
            $choice.started=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
            $q.active=$choice
        }
        if(Invoke-QueueStorage $snapshot $q){return $q.active}
    }
    throw 'Queue claim contention'
}
function Set-SpotStage($Item,$Stage,[switch]$Complete) {
    for($i=0;$i -lt 20;$i++){
        $snapshot=Invoke-QueueStorage
        $q=$snapshot.data
        if(!$q.active -or $q.active.id -ne $Item.id -or $q.active.owner -ne $Item.owner){throw 'Queue ownership changed'}
        $q.active.stage=$Stage
        $now=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        if($Stage -eq 'running'){$q.active.bootstrapped=$now}
        if($Stage -eq 'cleanup' -and !$q.active.cleanup){$q.active.cleanup=$now}
        if($Complete){
            $q.active.finished=$now
            $q.active.seconds=$q.active.finished-$q.active.started
            $q.active.waitSeconds=$q.active.started-$q.active.queued
            $q.history=@((@($q.history)+@($q.active))|Select-Object -Last 500)
            $q.active=$null
        }
        if(Invoke-QueueStorage $snapshot $q){return}
    }
    throw 'Queue update contention'
}
function Test-ControllerStopped($Owner) {
    if($Owner -notmatch '^[a-f0-9-]{36}$'){throw 'Invalid automation job ID'}
    $subscription=Get-AutomationVariable -Name 'SpotSubscription'
    $uri="https://management.azure.com/subscriptions/$subscription/resourceGroups/omniwright-ci/providers/Microsoft.Automation/automationAccounts/omni-spot-auto/jobs/$Owner`?api-version=2023-11-01"
    $job=Invoke-RestMethod -Uri $uri -Headers (Get-SpotAzureHeaders) -TimeoutSec 30
    $job.properties.status -in 'Failed','Stopped','Completed'
}
function Select-SpotRepo($Item) {
    $script:repoId=$repos[$Item.repo]
    if(!$script:repoId -or $Item.id -cnotmatch '^[1-9]\d{9,12}$' -or $Item.sha -cnotmatch '^[a-f0-9]{40}$'){throw 'Invalid queued job'}
    $script:api="https://api.github.com/repos/Omni-Wright/$($Item.repo)"
    $script:name="ow$($Item.id)"
    $script:gh=Get-SpotGitHubHeaders
}
function Get-SpotJob($Item) {
    $job=Invoke-RestMethod -Uri "$script:api/actions/jobs/$($Item.id)" -Headers $script:gh -UserAgent 'Omni-Spot' -TimeoutSec 30
    if($job.id -ne $Item.id -or $job.run_id -ne $Item.run -or $job.run_attempt -ne $Item.attempt -or $job.head_sha -cne $Item.sha -or $job.head_branch -cne 'main' -or "omni-spot-$($Item.run)-$($Item.attempt)" -cnotin $job.labels){throw 'GitHub job identity changed'}
    $job
}
function Get-SpotEligibility($Item) {
    Select-SpotRepo $Item
    $job=Get-SpotJob $Item
    if($job.status -eq 'completed'){return 'cancelled'}
    if($job.status -ne 'queued'){return 'waiting'}
    $run=Invoke-RestMethod -Uri "$script:api/actions/runs/$($Item.run)/attempts/$($Item.attempt)" -Headers $script:gh -UserAgent 'Omni-Spot' -TimeoutSec 30
    $expected=if($Item.repo -in 'Omniwright-Windows','Omniwright-Linux'){'.github/workflows/plugins-release.yml'}else{'.github/workflows/module.yml'}
    if($run.event -notin 'push','workflow_dispatch' -or $run.head_branch -cne 'main' -or $run.head_sha -cne $Item.sha -or $run.head_repository.id -ne $script:repoId -or $run.id -ne $Item.run -or $run.run_attempt -ne $Item.attempt){throw 'Ineligible workflow run'}
    $bundled=$Item.repo -ceq 'Omniwright-Windows' -and $run.event -eq 'workflow_dispatch' -and $run.path -ceq '.github/workflows/windows.yml'
    if(!$bundled -and $run.path -cne $expected){throw 'Unexpected release workflow'}
    if($Item.repo -in 'Omniwright-Windows','Omniwright-Linux' -and !$bundled){
        $file=Invoke-RestMethod -Uri "$script:api/contents/repositories.lock.json?ref=$($Item.sha)" -Headers $script:gh -UserAgent 'Omni-Spot' -TimeoutSec 30
        $pins=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($file.content))|ConvertFrom-Json
        if(@($pins.PSObject.Properties).Count -ne 4){throw 'Unsupported host dependencies'}
        foreach($id in 'code','image','uiux','video'){
            $sha=$pins.$id
            if($sha -cnotmatch '^[a-f0-9]{40}$'){throw "Missing $id pin"}
            $receipt=Invoke-RestMethod -Uri "https://omniwright.in/modules/registry/$id/$sha.json" -MaximumRedirection 0 -TimeoutSec 15
            if($receipt.product -cne $id -or $receipt.sha -cne $sha -or $receipt.api -ne 1 -or $receipt.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $receipt.version -cnotmatch '^\d+\.\d\.\d{1,2}$'){throw "Invalid $id receipt"}
        }
    }
    'provision'
}

# Call only after confirming the runner, VM and associated resources are gone.
# A lost connection can precede GitHub's terminal state. Leave the slot fenced
# for the scheduled recovery job if GitHub is still processing that attempt.
function Get-SpotOutcome($Item) {
    for($i=0;$i -lt 7;$i++){
        if($i){Start-Sleep -Seconds 10}
        $job=Get-SpotJob $Item
        if($job.status -eq 'completed' -and $job.conclusion){return $job.conclusion}
        if($job.status -eq 'queued'){
            # No other runner can accept this attempt-specific label.
            Write-Warning "Unserved job $($Item.id) needs cancellation or a new attempt"
            return 'unserved'
        }
    }
    throw "Waiting for GitHub completion of $($Item.id)"
}

function New-SpotEntry($repo,$j) {
    [pscustomobject]@{
    repo=$repo;id=[string]$j.id;run=[string]$j.run_id;attempt=[string]$j.run_attempt;sha=$j.head_sha
    queued=([DateTimeOffset]::Parse($j.created_at)).ToUnixTimeSeconds();started=0;bootstrapped=0;cleanup=0;finished=0;seconds=0;waitSeconds=0
    owner='';controller=[guid]::NewGuid().ToString('N');stage='pending'
}
}

# Reconcile signed events lost to webhook throttling using the App's authenticated
# GitHub view. Discovery never provisions. Claim-SpotWork rechecks each attempt.
function Sync-SpotAdmissions {
    $q=(Invoke-QueueStorage).data
    $known=@($q.active.id)+@($q.pending.id)+@($q.history.id)
    $missed=@()
    foreach($repo in $repos.Keys){
        try{
            $script:repoId=$repos[$repo]
            $headers=Get-SpotGitHubHeaders
            $root="https://api.github.com/repos/Omni-Wright/$repo/actions"
            $expected=if($repo -in 'Omniwright-Windows','Omniwright-Linux'){'.github/workflows/plugins-release.yml'}else{'.github/workflows/module.yml'}
            for($page=1;$page -le 10;$page++){
                $runs=Invoke-RestMethod "$root/runs?branch=main&status=queued&per_page=100&page=$page" -Headers $headers -UserAgent 'Omni-Spot' -TimeoutSec 20
                if($null -eq $runs.total_count){throw 'Run list unavailable'}
                foreach($run in $runs.workflow_runs){
                    $bundled=$repo -ceq 'Omniwright-Windows' -and $run.event -eq 'workflow_dispatch' -and $run.path -ceq '.github/workflows/windows.yml'
                    if(!$bundled -and $run.path -cne $expected){continue}
                    if($run.status -ne 'queued' -or $run.head_branch -cne 'main' -or $run.event -notin 'push','workflow_dispatch' -or $run.head_repository.id -ne $script:repoId){continue}
                    if($run.head_sha -cnotmatch '^[a-f0-9]{40}$' -or $run.id -notmatch '^[1-9]\d*$' -or $run.run_attempt -notmatch '^[1-9]\d*$'){continue}
                    $jobs=Invoke-RestMethod "$root/runs/$($run.id)/attempts/$($run.run_attempt)/jobs?per_page=100" -Headers $headers -UserAgent 'Omni-Spot' -TimeoutSec 20
                    foreach($j in $jobs.jobs){
                        if($j.status -ne 'queued' -or $j.head_branch -cne 'main' -or $j.head_sha -cne $run.head_sha -or $j.run_id -ne $run.id -or $j.run_attempt -ne $run.run_attempt){continue}
                        if([string]$j.id -in $known -or $j.id -cnotmatch '^[1-9]\d{9,12}$' -or "omni-spot-$($j.run_id)-$($j.run_attempt)" -cnotin $j.labels){continue}
                        $missed+=New-SpotEntry $repo $j
                    }
                }
                if($page*100 -ge $runs.total_count){break}
            }
        }catch{Write-Warning "Queue reconciliation unavailable for $repo at line $($_.InvocationInfo.ScriptLineNumber)"}
    }
    foreach($entry in ($missed|Sort-Object queued,id)){
        Add-SpotWork $entry
        Write-Output "Reconciled GitHub job $($entry.repo) $($entry.id)"
    }
}

# Azure may already have removed the VM while GitHub still reports the
# ephemeral runner as busy. Never DELETE a busy registration or release its slot.
function Wait-SpotRunnerIdle($Item) {
    for($i=0;$i -le 30;$i++){
        $runner=Get-SpotRunner
        if(!$runner -or !$runner.busy){return $runner}
        if(!$i){Write-Warning "Waiting for GitHub runner settlement $($Item.id)"}
        if($i -lt 30){Start-Sleep -Seconds 10}
    }
    throw "GitHub runner remains busy for $($Item.id)"
}
