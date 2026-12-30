function Remove-DisposableQaProfile($Account) {
    $sid = $Account.SID.Value
    $owner = "$env:COMPUTERNAME\$($Account.Name)"
    if ($Account.Name -cnotmatch '^owqa[0-9a-f]{12}$' -or (Get-LocalUser -SID $Account.SID).Name -cne $Account.Name) {
        throw 'Refusing to clean up an unexpected account'
    }
    Disable-LocalUser -SID $Account.SID
    # Task completion can precede exit of user processes and release of HKCU.
    $deadline = [DateTime]::UtcNow.AddMinutes(3)
    do {
        $record = Get-CimInstance Win32_UserProfile -Filter "SID='$sid'"
        if (!$record) { return }
        if ($record.Special -or $record.SID -ne $sid) { throw 'Refusing to remove an unrelated profile' }
        if (!$record.Loaded) {
            Remove-CimInstance -InputObject $record
            if (Get-CimInstance Win32_UserProfile -Filter "SID='$sid'") { throw 'Disposable profile removal failed' }
            return
        }
        foreach ($child in (Get-Process -IncludeUserName | Where-Object UserName -eq $owner)) {
            if (!$child.HasExited) {
                Write-Output "Stopping remaining QA process $($child.ProcessName)"
                Stop-Process -InputObject $child -Force
            }
        }
        Start-Sleep -Seconds 2
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Disposable QA profile is still in use (references $($record.refCount))"
}
