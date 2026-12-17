$ErrorActionPreference='Stop'
. "$PSScriptRoot/queue.ps1"
$script:data='{"schema":1,"active":null,"pending":[],"history":[]}'
$script:revision=1
$script:conflict=$true
$script:stopped=$false
$script:ready=$false
function Invoke-QueueStorage($Snapshot,$State) {
    if(!$State){return @{etag=$script:revision;data=($script:data|ConvertFrom-Json)}}
    if($script:conflict){$script:conflict=$false;$script:revision++;return $false}
    if($Snapshot.etag -ne $script:revision){return $false}
    $script:data=$State|ConvertTo-Json -Compress -Depth 10
    $script:revision++
    $true
}
function Get-SpotEligibility($Item) {
    if($Item.id -eq '1' -and !$script:ready){return 'waiting'}
    if($Item.id -eq '4'){return 'cancelled'}
    'provision'
}
function Test-ControllerStopped($Owner){$script:stopped}
function Assert-Queue($Ok){if(!$Ok){throw "Queue assertion at $($MyInvocation.ScriptLineNumber)"}}
foreach($id in '1','2','2','3','4'){
    Add-SpotWork ([pscustomobject]@{id=$id;owner='';stage='pending';queued=1;started=0;bootstrapped=0;cleanup=0;finished=0;seconds=0;waitSeconds=0})
}
Assert-Queue ((Invoke-QueueStorage).data.pending.Count -eq 4)
$script:conflict=$true
$first=Claim-SpotWork 'A'
Assert-Queue ($first.id -eq '2')
Set-SpotStage $first 'running'
Assert-Queue (!(Claim-SpotWork 'B'))
Set-SpotStage $first 'cleanup'
Assert-Queue (!(Claim-SpotWork 'C'))
$script:stopped=$true
$recovery=Claim-SpotWork 'B'
$script:stopped=$false
Assert-Queue ($recovery.id -eq '2' -and $recovery.stage -eq 'recovery')
try{Set-SpotStage $first 'success' -Complete;throw 'Stale owner won'}catch{if($_.Exception.Message -ne 'Queue ownership changed'){throw}}
Assert-Queue (!(Claim-SpotWork 'C'))
Set-SpotStage $recovery 'failed' -Complete
Add-SpotWork ([pscustomobject]@{id='2'})
$second=Claim-SpotWork 'C'
Assert-Queue ($second.id -eq '3')
$script:ready=$true
Set-SpotStage $second 'success' -Complete
$third=Claim-SpotWork 'C'
Assert-Queue ($third.id -eq '1')
Set-SpotStage $third 'success' -Complete
$last=Claim-SpotWork 'C'
Assert-Queue ($last.stage -eq 'cancelled')
Set-SpotStage $last 'cancelled' -Complete
Assert-Queue (!(Claim-SpotWork 'C'))
Assert-Queue (((Invoke-QueueStorage).data.history.id -join ',') -eq '2,3,1,4')
Write-Output 'PASS conditional retry, deduplication, dependency waits, exclusive ownership, stale owner, recovery, cleanup, cancellation and queue continuation'

$history=(Invoke-QueueStorage).data.history
Assert-Queue ($history[0].cleanup -gt 0 -and $history[0].bootstrapped -gt 0)
$snapshotFile=Join-Path ([IO.Path]::GetTempPath()) ("spot-"+[guid]::NewGuid().ToString('N')+".json")
try{
    [IO.File]::WriteAllText($snapshotFile,$script:data)
    $report=@(& "$PSScriptRoot/status.ps1" -Path $snapshotFile)
    Assert-Queue ($report.Count -eq 4 -and $report[0].Stage -eq 'failed' -and $report[3].Stage -eq 'cancelled')
}finally{
    if(Test-Path -LiteralPath $snapshotFile){Remove-Item -LiteralPath $snapshotFile}
}
Write-Output 'PASS stage timestamps and private queue history'

function Start-Sleep {}
function Get-SpotJob($Item) {
    $script:checks++
    if($script:checks -ge $terminal){return @{status='completed';conclusion='failure'}}
    @{status=$phase}
}
$script:checks=0
$terminal=3
$phase='in_progress'
Assert-Queue ((Get-SpotOutcome $first) -eq 'failure' -and $script:checks -eq 3)
$terminal=100
try{Get-SpotOutcome $first;throw 'Unsettled attempt released'}catch{if($_.Exception.Message -notlike 'Waiting for GitHub completion*'){throw}}
$phase='queued'
Assert-Queue ((Get-SpotOutcome $first -WarningAction SilentlyContinue) -eq 'unserved')
Write-Output 'PASS delayed GitHub completion, unserved attempt and unsettled job fencing'

$script:observations=0
function Get-SpotRunner {
    $script:observations++
    if($script:observations -le $busyCount){return @{id=10;busy=$true;status='offline'}}
    if($registered){return @{id=10;busy=$false;status='offline'}}
}
$busyCount=2
$registered=$false
Assert-Queue (!(Wait-SpotRunnerIdle $first) -and $script:observations -eq 3)
$script:observations=0
$registered=$true
Assert-Queue ((Wait-SpotRunnerIdle $first).id -eq 10 -and $script:observations -eq 3)
$script:observations=0
$busyCount=40
try{Wait-SpotRunnerIdle $first;throw 'Busy runner was released'}catch{if($_.Exception.Message -notlike 'GitHub runner remains busy*'){throw}}
Write-Output 'PASS delayed runner disappearance, idle recovery and busy registration fencing'
