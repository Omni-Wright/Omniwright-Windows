param([switch]$Preflight)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or
    $env:GITHUB_REPOSITORY -cne 'Omni-Wright/Omniwright-Windows' -or
    ![Security.Principal.WindowsIdentity]::GetCurrent().IsSystem) {
    throw 'NSIS lifecycle requires an isolated Windows Spot runner'
}

# WebView2 rejects SYSTEM. Give the current-user installer a real HKCU and profile.
if ($PSVersionTable.PSEdition -eq 'Core') {
    $options = if ($Preflight) { @('-Preflight') } else { @() }
    & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $PSCommandPath @options
    if ($LASTEXITCODE) { throw 'NSIS lifecycle failed' }
    return
}
$name = 'owqa' + [guid]::NewGuid().ToString('N').Substring(0,12)
$password = [guid]::NewGuid().ToString('N') + 'aA!1'
$secure = ConvertTo-SecureString $password -AsPlainText -Force
$nodeDir = Split-Path -Parent (Get-Command node.exe).Source
$script = Join-Path $PSScriptRoot 'verify-nsis-user.ps1'
$output = New-Item -ItemType Directory -Path 'artifacts/module-native' -Force
$log = Join-Path $output.FullName "$name.log"
$user = New-LocalUser -Name $name -Password $secure -AccountExpires (Get-Date).AddHours(1)
try {
    $sid = $user.SID.Value
    $users = Get-LocalGroup -SID 'S-1-5-32-545'
    if ($sid -notin (Get-LocalGroupMember -Group $users).SID.Value) {
        Add-LocalGroupMember -Group $users -Member $user
    }
    & icacls.exe $output.FullName /grant "*$($sid):(OI)(CI)M" | Out-Null
    if ($LASTEXITCODE) { throw 'Cannot grant access to native evidence directory' }
    $arguments = '-NoProfile -NonInteractive -File "{0}" -ExpectedSid "{1}" -NodeDirectory "{2}"' -f $script,$sid,$nodeDir
    if ($Preflight) { $arguments += ' -Preflight' }
    $action = New-ScheduledTaskAction -Execute (Get-Command pwsh.exe).Source -WorkingDirectory (Get-Location).Path -Argument $arguments
    Register-ScheduledTask -TaskName $name -Action $action -User "$env:COMPUTERNAME\$name" -Password $password -RunLevel Limited | Out-Null
    try {
        Start-ScheduledTask -TaskName $name
        $deadline = (Get-Date).AddMinutes($(if ($Preflight) { 2 } else { 15 }))
        do {
            Start-Sleep -Seconds 2
            $task = Get-ScheduledTask -TaskName $name
            $info = Get-ScheduledTaskInfo -TaskName $name
            if ((Get-Date) -gt $deadline) { throw 'Installed desktop checks timed out' }
        } while ($task.State -in 'Running','Queued' -or $info.LastTaskResult -eq 267011)
        if ($info.LastTaskResult -ne 0 -or !(Test-Path -LiteralPath $log) -or
            (!$Preflight -and !(Test-Path -LiteralPath 'artifacts/module-native/result.json'))) {
            throw "Installed desktop checks failed with task result $($info.LastTaskResult)"
        }
    } finally {
        Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -TaskName $name -Confirm:$false
    }
} finally {
    Remove-LocalUser -SID $user.SID
    if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log }
}
