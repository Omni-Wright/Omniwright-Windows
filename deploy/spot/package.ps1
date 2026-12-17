# Produce a standalone Azure Automation runbook without reading credentials.
param([Parameter(Mandatory)][string]$OutputFile)
$ErrorActionPreference = 'Stop'
function Read-Asset([string]$Name) {
    [IO.File]::ReadAllText((Join-Path $PSScriptRoot $Name)).Replace([string][char]13, '')
}
function Encode-Asset([string]$Text) {
    [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($Text))
}
$vm = Read-Asset 'vm.json'
$null = $vm | ConvertFrom-Json
$linux = (Read-Asset 'start.sh').Replace('TOOLS_B64', (Encode-Asset (Read-Asset 'linux-tools.sh')))
$windows = (Read-Asset 'start.ps1').Replace('TOOLS_B64', (Encode-Asset (Read-Asset 'windows-tools.ps1')))
$runbook = (Read-Asset 'runner.ps1').Replace('# QUEUE_FUNCTIONS', (Read-Asset 'queue.ps1')).Replace('VM_TEMPLATE', (Encode-Asset $vm)).Replace('LINUX_START', (Encode-Asset $linux)).Replace('WINDOWS_START', (Encode-Asset $windows))
$null = [scriptblock]::Create($runbook)
$null = [scriptblock]::Create($windows)
$null = [scriptblock]::Create((Read-Asset 'windows-tools.ps1'))
$path = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputFile)
[IO.File]::WriteAllText($path, $runbook, (New-Object Text.UTF8Encoding($false)))
