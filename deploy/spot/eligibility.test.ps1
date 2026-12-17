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
