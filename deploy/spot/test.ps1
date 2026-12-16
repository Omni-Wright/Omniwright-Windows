# Exercise the webhook admission checks locally without network or Azure credentials.
$ErrorActionPreference = 'Stop'
$testSecret = 'fixture'
function Get-AutomationVariable($Name) {
    if ($Name -eq 'SpotWebhookKey') { return $testSecret }
    if ($Name -eq 'SpotSubscription') { return 'fake-subscription' }
    if ($Name -eq 'SpotPrivateKey') { throw 'Reached authentication' }
    throw "Unexpected variable $Name"
}
function Invoke-RestMethod { throw 'Unexpected network request' }
function Test-Delivery($Case, $Expected, $Mutate, [switch]$Tamper) {
    $event = @{
        action='queued'
        repository=@{id=1496156728;name='Omniwright-Code';full_name='Omni-Wright/Omniwright-Code'}
        workflow_job=@{
            id=153228368663;run_id=42;run_attempt=1;labels=@('self-hosted','omni-spot-42-1')
            head_branch='linux-build';status='queued';created_at=[DateTimeOffset]::UtcNow.ToString('o')
        }
    }
    & $Mutate $event
    $body = $event | ConvertTo-Json -Depth 6 -Compress
    $mac = New-Object System.Security.Cryptography.HMACSHA256
    $mac.Key = [Text.Encoding]::UTF8.GetBytes($testSecret)
    $sig = -join ($mac.ComputeHash([Text.Encoding]::UTF8.GetBytes($body)) | ForEach-Object { $_.ToString('x2') })
    $mac.Dispose()
    if ($Tamper) { $body += ' ' }
    $actual = 'Ignored'
    try {
        & "$PSScriptRoot/runner.ps1" -WebhookData @{RequestBody=$body;RequestHeader=@{'X-Hub-Signature-256'="sha256=$sig"}}
    } catch { $actual = $_.Exception.Message }
    if ($actual -ne $Expected) { throw "$Case failed, expected $Expected, got $actual" }
    Write-Output "PASS $Case"
}
Test-Delivery 'tamper' 'Signature mismatch' {} -Tamper
Test-Delivery 'repository' 'Unexpected repository' {param($e) $e.repository.id = 1}
Test-Delivery 'wrong owner' 'Unexpected repository' {param($e) $e.repository.full_name = 'other/Omniwright-Code'}
Test-Delivery 'completed' 'Ignored' {param($e) $e.action = 'completed'}
Test-Delivery 'main' 'Ignored' {param($e) $e.workflow_job.head_branch = 'main'}
Test-Delivery 'label mismatch' 'Ignored' {param($e) $e.workflow_job.run_attempt = 2}
Test-Delivery 'expired' 'Expired event' {param($e) $e.workflow_job.created_at = [DateTimeOffset]::UtcNow.AddHours(-1).ToString('o')}
Test-Delivery 'linux' 'Reached authentication' {}
Test-Delivery 'windows' 'Reached authentication' {param($e) $e.workflow_job.head_branch = 'windows-build'}
