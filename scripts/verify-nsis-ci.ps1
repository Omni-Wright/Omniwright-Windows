param([switch]$Preflight)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or
    $env:GITHUB_REPOSITORY -cne 'Omni-Wright/Omniwright-Windows' -or
    ![Security.Principal.WindowsIdentity]::GetCurrent().IsSystem) {
    throw 'NSIS lifecycle requires an isolated Windows Spot runner'
}

# WebView2 rejects SYSTEM. Give the current-user installer a real HKCU and profile.
$name = 'owqa' + [guid]::NewGuid().ToString('N').Substring(0,12)
$password = [guid]::NewGuid().ToString('N') + 'aA!1'
$secure = ConvertTo-SecureString $password -AsPlainText -Force
$nodeDir = Split-Path -Parent (Get-Command node.exe).Source
$script = Join-Path $PSScriptRoot 'verify-nsis-user.ps1'
$output = New-Item -ItemType Directory -Path 'artifacts/module-native' -Force
$log = Join-Path $output.FullName "$name.log"
$pipe = $null
$qa = @($env:OMNIWRIGHT_QA_EMAIL, $env:OMNIWRIGHT_QA_PASSWORD,
        $env:OMNIWRIGHT_CERT_THUMBPRINT, $env:OMNIWRIGHT_PUBLISHER_SUBJECT, $env:OMNIWRIGHT_WINDOWS_RELEASE)
Remove-Item Env:OMNIWRIGHT_QA_EMAIL, Env:OMNIWRIGHT_QA_PASSWORD -ErrorAction SilentlyContinue
if (!$Preflight -and (!$qa[0] -or !$qa[1])) { throw 'Missing native QA identity' }
if ($qa[4] -cnotin 'unsigned','signed') { throw 'Missing Windows release policy' }
if (!$Preflight -and $qa[4] -ceq 'signed' -and ($qa[2] -notmatch '^[a-f0-9]{40}$' -or [string]::IsNullOrWhiteSpace($qa[3]))) {
    throw 'Missing approved signing identity'
}
$user = New-LocalUser -Name $name -Password $secure -AccountExpires (Get-Date).AddHours(1)
try {
    $sid = $user.SID.Value
    $users = Get-LocalGroup -SID 'S-1-5-32-545'
    if ($sid -notin (Get-LocalGroupMember -Group $users).SID.Value) {
        Add-LocalGroupMember -Group $users -Member $user
    }
    # Server 2025 grants batch logon to Performance Log Users. Keep the task non-admin.
    Add-LocalGroupMember -Group (Get-LocalGroup -SID 'S-1-5-32-559') -Member $user
    & icacls.exe $output.FullName /grant "*$($sid):(OI)(CI)M" | Out-Null
    if ($LASTEXITCODE) { throw 'Cannot grant access to native evidence directory' }
    $arguments = '-NoProfile -NonInteractive -File "{0}" -ExpectedSid "{1}" -NodeDirectory "{2}"' -f $script,$sid,$nodeDir
    if ($Preflight) { $arguments += ' -Preflight' }
    else {
        # Only this disposable user's SID can read the one-time handoff.
        $acl = New-Object System.IO.Pipes.PipeSecurity
        $acl.SetAccessRuleProtection($true, $false)
        $acl.AddAccessRule([IO.Pipes.PipeAccessRule]::new($user.SID, 'Read', 'Allow'))
        $acl.AddAccessRule([IO.Pipes.PipeAccessRule]::new([Security.Principal.WindowsIdentity]::GetCurrent().User, 'FullControl', 'Allow'))
        $pipe = [IO.Pipes.NamedPipeServerStream]::new($name, 'Out', 1, 'Byte', 'Asynchronous', 4096, 4096, $acl)
        $pending = $pipe.BeginWaitForConnection($null, $null)
    }
    $action = New-ScheduledTaskAction -Execute (Get-Command pwsh.exe).Source -WorkingDirectory (Get-Location).Path -Argument $arguments
    Register-ScheduledTask -TaskName $name -Action $action -User "$env:COMPUTERNAME\$name" -Password $password -RunLevel Limited | Out-Null
    try {
        Start-ScheduledTask -TaskName $name
        if ($pipe) {
            if (!$pending.AsyncWaitHandle.WaitOne(60000)) { throw 'QA identity handoff timed out' }
            $pipe.EndWaitForConnection($pending)
            $writer = [IO.StreamWriter]::new($pipe)
            try {
                $writer.WriteLine((ConvertTo-Json -Compress -InputObject $qa))
            } finally {
                $writer.Dispose()
                $qa = $null
            }
        }
        $deadline = (Get-Date).AddMinutes($(if ($Preflight) { 2 } else { 15 }))
        do {
            Start-Sleep -Seconds 2
            $task = Get-ScheduledTask -TaskName $name
            $info = Get-ScheduledTaskInfo -TaskName $name
            if ((Get-Date) -gt $deadline) {
                throw "Installed desktop checks timed out. State $($task.State), task result $($info.LastTaskResult)"
            }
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
    if ($pipe) { $pipe.Dispose() }
    try {
        $sid = $user.SID.Value
        & icacls.exe $output.FullName /remove:g "*$sid" | Out-Null
        if ($LASTEXITCODE) { throw 'Cannot remove native evidence access' }
        $profile = Get-CimInstance Win32_UserProfile -Filter "SID='$sid'"
        if ($profile) {
            if ($profile.Special) { throw 'Refusing to remove a system profile' }
            for ($i = 0; $profile.Loaded -and $i -lt 30; $i++) {
                Start-Sleep -Seconds 1
                $profile = Get-CimInstance Win32_UserProfile -Filter "SID='$sid'"
            }
            if ($profile.Loaded) { throw 'Disposable QA profile is still in use' }
            if ($profile) { Remove-CimInstance -InputObject $profile }
        }
        Write-Output 'Removed disposable test profile and evidence access'
    } finally {
        Remove-LocalUser -SID $user.SID
        if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log }
    }
}
