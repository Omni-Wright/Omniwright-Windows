$ErrorActionPreference='Stop'
. "$PSScriptRoot/queue.ps1"
$repos=@{'Omniwright-Windows'=1496156645;'Omniwright-Code'=1496156728}
function Get-SpotGitHubHeaders { @{} }
$sha='a'*40
$case='eligible'
function Invoke-RestMethod($Uri,$Headers,$UserAgent,$TimeoutSec,$MaximumRedirection){
    if($Uri -like '*/actions/jobs/*'){
        return @{id='123456789012';run_id=12;run_attempt=1;head_sha=$sha;head_branch='main';status='queued';labels=@('omni-spot-12-1')}
    }
    if($Uri -like '*/actions/runs/*'){
        $path=if($script:repoId -eq 1496156645){'.github/workflows/plugins-release.yml'}else{'.github/workflows/module.yml'}
        $trigger=if($case -eq 'pull_request'){'pull_request'}else{'push'}
        return @{id=12;run_attempt=1;head_sha=$sha;head_branch='main';event=$trigger;path=$path;head_repository=@{id=$script:repoId}}
    }
    if($Uri -like '*/contents/repositories.lock.json*'){
        $deps=@{code=$sha;image=$sha;uiux=$sha;video=$sha}
        if($case -eq 'cycle'){$deps.windows=$sha}
        return @{content=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($deps|ConvertTo-Json)))}
    }
    if($Uri -match '^https://omniwright.in/modules/registry/(code|image|uiux|video)/([a-f0-9]{40}).json$'){
        if($Headers){throw 'GitHub headers leaked to distribution endpoint'}
        $digest=if($case -eq 'corrupt'){'wrong'}else{'b'*64}
        return @{product=$Matches[1];sha=$Matches[2];api=1;sha256=$digest;version='0.3.0'}
    }
    throw 'Unexpected request'
}
$entry=@{repo='Omniwright-Windows';id='123456789012';run=12;attempt=1;sha=$sha}
if((Get-SpotEligibility $entry) -ne 'provision'){throw 'Host did not resolve four receipts'}
foreach($case in 'pull_request','cycle','corrupt'){
    $reason=$null
    try{Get-SpotEligibility $entry|Out-Null}catch{$reason=$_.Exception.Message}
    if($reason -notmatch 'Ineligible workflow run|Unsupported host dependencies|Invalid code receipt'){throw "Expected rejection for $case but got $reason"}
}
$entry.repo='Omniwright-Code'
if((Get-SpotEligibility $entry) -ne 'provision'){throw 'Plugin blocked by host dependencies'}
Write-Output 'PASS job and run eligibility, host pin receipts, dependency shape and unrelated plugin continuation'

# GitHub API recovery is restricted to exact main jobs with run-specific labels.
$repos=@{'Omniwright-Code'=1496156728}
function Invoke-QueueStorage { @{data=@{active=@{id='123456789011'};pending=@(@{id='123456789012'});history=@(@{id='123456789013'})}} }
$added=@()
function Add-SpotWork($item){$script:added+=$item}
function Invoke-RestMethod($Uri,$Headers,$UserAgent,$TimeoutSec){
    if($Uri -match '/runs\?branch=main&status=queued&per_page=100&page=1$'){
        $runs=foreach($id in 10..15){
            $r=@{id=$id;status='queued';head_branch='main';event='push';path='.github/workflows/module.yml';head_repository=@{id=1496156728};head_sha=$sha;run_attempt=1}
            if($id -eq 11){$r.event='pull_request'}
            if($id -eq 12){$r.head_repository.id=10}
            if($id -eq 13){$r.path='.github/workflows/unrelated.yml'}
            if($id -eq 14){$r.head_branch='test'}
            if($id -eq 15){$r.status='completed'}
            $r
        }
        return @{total_count=6;workflow_runs=$runs}
    }
    if($Uri -notmatch '/runs/10/attempts/1/jobs\?per_page=100$'){throw 'Unexpected discovery request'}
    $jobs=foreach($i in 1..7){
        $job=@{id="12345678901$i";run_id=10;run_attempt=1;status='queued';head_sha=$sha;head_branch='main';labels=@('omni-spot-10-1');created_at='2026-12-17T10:00:00Z'}
        if($i -eq 4){$job.labels=@('other')}
        if($i -eq 5){$job.run_attempt=2}
        if($i -eq 6){$job.head_sha='b'*40}
        $job
    }
    return @{jobs=$jobs}
}
Sync-SpotAdmissions
if($added.Count -ne 1 -or $added[0].id -ne '123456789017' -or $added[0].stage -ne 'pending' -or $added[0].repo -ne 'Omniwright-Code'){throw 'Wrong set of recovered jobs'}
Write-Output 'PASS missing event recovery, duplicate histories, branch, repository, workflow, attempt and label checks'
