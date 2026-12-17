# Run with a private queue snapshot, downloaded using an authorized storage identity.
param([Parameter(Mandatory)][string]$Path)
$ErrorActionPreference='Stop'
$q=Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json
if($q.schema -ne 1 -or $q.pending -isnot [array] -or $q.history -isnot [array]){throw 'Invalid queue'}
$now=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$times=@($q.history | Where-Object {$_.stage -eq 'success' -and $_.seconds -gt 0} | Select-Object -Last 20)
$average=if($times){[int](($times|Measure-Object seconds -Average).Average)}
$estimate=0
$position=0
foreach($entry in @($q.history)+@($q.active)+@($q.pending)){
    if(!$entry){continue}
    $pending=!$entry.started
    if($pending){$position++}
    $elapsed=if(!$pending){if($entry.finished){$entry.seconds}else{$now-$entry.started}}
    [pscustomobject]@{
        Repo=$entry.repo;Run="$($entry.run)-$($entry.attempt)";Commit=$entry.sha;Stage=$entry.stage
        Position=$(if($pending){$position})
        QueueSeconds=$(if($pending){$now-$entry.queued}else{$entry.started-$entry.queued})
        EstimatedWaitSeconds=$(if($pending -and $average){$estimate})
        StartedUtc=$(if(!$pending){[DateTimeOffset]::FromUnixTimeSeconds($entry.started).UtcDateTime})
        ElapsedSeconds=$elapsed
        ProvisioningSeconds=$(if($entry.bootstrapped){$entry.bootstrapped-$entry.started})
        CleanupSeconds=$(if($entry.finished -and $entry.cleanup){$entry.finished-$entry.cleanup})
        OverBudget=$(if(!$pending){$elapsed -gt 3600})
        FinishedUtc=$(if($entry.finished){[DateTimeOffset]::FromUnixTimeSeconds($entry.finished).UtcDateTime})
    }
    if(!$entry.finished -and $average){$estimate+=[Math]::Max(0,$average-[int]$elapsed)}
}
