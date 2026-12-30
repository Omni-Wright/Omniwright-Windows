$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/qa-profile-cleanup.ps1"
Add-Type -Path "$PSScriptRoot/WindowsQaSession.cs"
$session = [WindowsQaSession]::new()
try {
    $session.Start('outside', '', '', '', '', '')
    throw 'Expected disposable account restriction'
} catch {
    if ($_.Exception.GetBaseException().Message -ne 'Expected an isolated QA account') { throw }
} finally {
    $session.Dispose()
}

$fixture = [pscustomobject]@{Name='owqa000000000001'; SID=[pscustomobject]@{Value='qa-sid'}}
function Get-LocalUser($SID) { $fixture }
function Disable-LocalUser($SID) { if ($SID.Value -ne 'qa-sid') { throw 'Wrong account' } }
function Get-Process([switch]$IncludeUserName) {
    [pscustomobject]@{UserName="$env:COMPUTERNAME\other"; ProcessName='other'; HasExited=$false}
    [pscustomobject]@{UserName="$env:COMPUTERNAME\$($fixture.Name)"; ProcessName='fixture'; HasExited=$false}
}
function Stop-Process($InputObject, [switch]$Force) {
    if ($InputObject.ProcessName -ne 'fixture') { throw 'Wrong process' }
    $script:stopped = $true
}
function Start-Sleep($Seconds) { if (!$script:stopped) { throw 'Expected process cleanup' } }
function Get-CimInstance($ClassName, $Filter) {
    if ($Filter -ne "SID='qa-sid'") { throw 'Wrong profile query' }
    if (!$script:removed) {
        [pscustomobject]@{SID='qa-sid'; Special=$script:special; Loaded=!$script:stopped}
    }
}
function Remove-CimInstance($InputObject) {
    if ($InputObject.Special -or $InputObject.Loaded) { throw 'Unsafe deletion' }
    $script:removed = $true
}
$script:special = $true
try {
    Remove-DisposableQaProfile $fixture
    throw 'Expected special profile rejection'
} catch {
    if ($_.Exception.Message -ne 'Refusing to remove an unrelated profile') { throw }
}
$script:special = $false
Remove-DisposableQaProfile $fixture
if (!$script:removed -or !$script:stopped) { throw 'Incomplete profile cleanup' }
Write-Output 'Verified profile cleanup against isolated fixtures'
