param(
    [Parameter(Mandatory)][string]$ExpectedSid,
    [Parameter(Mandatory)][string]$NodeDirectory,
    [switch]$Preflight
)
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if ($identity.User.Value -ne $ExpectedSid -or $env:USERNAME -notmatch '^owqa[a-f0-9]{12}$' -or
    ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Refusing to test outside the disposable standard user profile'
}
$env:PATH = "$NodeDirectory;$env:PATH"
$env:RUNNER_TEMP = Join-Path $env:LOCALAPPDATA 'Temp'
New-Item -ItemType Directory -Path $env:RUNNER_TEMP -Force | Out-Null
Start-Transcript -LiteralPath "artifacts/module-native/$env:USERNAME.log" | Out-Null
try {
    Write-Output "Running installed WebView2 checks as $env:USERNAME"
    if ($Preflight) {
        if (!(Test-Path "Registry::HKEY_USERS\$ExpectedSid") -or
            !(Test-Path "${env:ProgramFiles(x86)}\Microsoft\EdgeWebView\Application\*\msedgewebview2.exe")) {
            throw 'Missing user registry or machine WebView2 runtime'
        }
        node -e "require('@playwright/test'); require('node:fs').accessSync('scripts/verify-modules-native.mjs')"
        if ($LASTEXITCODE) { throw 'Cannot use the repository test tools' }
        node --input-type=module -e "import { preflightProfile } from './scripts/qa-account.mjs'; preflightProfile()"
        if ($LASTEXITCODE) { throw 'Disposable Windows QA profile preflight failed' }
        Write-Output 'Verified user profile, WebView2 runtime and Playwright access'
        Stop-Transcript | Out-Null
        return
    }
    $pipe = [IO.Pipes.NamedPipeClientStream]::new('.', $env:USERNAME, 'In')
    try {
        $pipe.Connect(30000)
        $reader = [IO.StreamReader]::new($pipe)
        try { $qa = ConvertFrom-Json -InputObject ($reader.ReadLine()) }
        catch { throw 'Invalid QA identity handoff' }
        if ($qa.Count -ne 5 -or !$qa[0] -or !$qa[1] -or $qa[4] -cnotin 'unsigned','signed') { throw 'Missing QA test identity or signing policy' }
        $env:OMNIWRIGHT_WINDOWS_RELEASE = $qa[4]
        $env:OMNIWRIGHT_CERT_THUMBPRINT = $qa[2]
        $env:OMNIWRIGHT_PUBLISHER_SUBJECT = $qa[3]
    } finally {
        $pipe.Dispose()
    }
    $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Prompt Router'
    $target = Join-Path $env:RUNNER_TEMP 'Omniwright-test'
    if ((Test-Path -LiteralPath $key) -or (Test-Path -LiteralPath $target)) {
        throw 'Refusing to replace an existing installation'
    }
    $release = 'src-tauri/target/x86_64-pc-windows-msvc/release'
    $verified = (Get-Content -LiteralPath 'artifacts/windows-before-install.json' -Raw | ConvertFrom-Json).before
    $version = (Get-Content package.json -Raw | ConvertFrom-Json).version
    $setup = (Resolve-Path -LiteralPath "$release/bundle/nsis/Omniwright_$($version)_x64-setup.exe").Path
    function Get-ExpectedPayloadHash($ReleasePath, $Artifact) {
        $expected = $verified.$Artifact
        if ($expected -notmatch '^[a-f0-9]{64}$') { throw "Missing pre-install digest for $Artifact" }
        if ($env:OMNIWRIGHT_WINDOWS_RELEASE -ceq 'signed') { return $expected }
        $loose = "$ReleasePath/omniwright.exe"
        if ((Get-FileHash -LiteralPath $loose).Hash -ne $expected) { throw 'Unsigned executable changed' }
        $predicted = node scripts/nsis-hash.mjs $loose
        if ($LASTEXITCODE -or $predicted -notmatch '^[a-f0-9]{64}$') { throw 'Cannot predict NSIS payload hash' }
        return $predicted
    }
    $hash = Get-ExpectedPayloadHash $release 'desktop/omniwright.exe'
    $binary = Join-Path $target 'omniwright.exe'
    $uninstall = Join-Path $target 'uninstall.exe'
    function Test-InstalledPublishers {
        & "$PSScriptRoot/verify-publisher.ps1" -Candidate $binary
        & "$PSScriptRoot/verify-publisher.ps1" -Candidate $uninstall
        & "$PSScriptRoot/verify-publisher.ps1" -Candidate (Join-Path $target 'uninstall-engine.exe')
    }
    function Invoke-InstallerCheck($Path, $Arguments) {
        $process = Start-Process -FilePath $Path -ArgumentList $Arguments -WindowStyle Hidden -PassThru -Wait
        if ($process.ExitCode -ne 0) { throw "Installer returned $($process.ExitCode)" }
    }
    # At this length NSIS 0.6.0 cannot launch its temporary child.
    $longTemp = (Join-Path $env:RUNNER_TEMP 'nested-').PadRight(243, 'x')
    [void][IO.Directory]::CreateDirectory($longTemp)
    function Test-Removal([switch]$Interactive) {
        $entry = Get-ItemProperty -LiteralPath $key
        if ($entry.UninstallString -ne ('"' + $uninstall + '"') -or
            $entry.QuietUninstallString -ne ('"' + $uninstall + '" /S')) { throw 'Unexpected uninstall registration' }
        $engine = Join-Path $target 'uninstall-engine.exe'
        $engineHash = (Get-FileHash -LiteralPath $engine).Hash
        $marker = Join-Path $env:APPDATA 'com.promptrouter.desktop\keep-on-uninstall.txt'
        [void][IO.Directory]::CreateDirectory((Split-Path $marker))
        Set-Content -LiteralPath $marker -Value $ExpectedSid
        $environment = @{ TEMP = $longTemp; TMP = $longTemp }
        if ($Interactive) {
            Add-Type -Path "$PSScriptRoot/UninstallDialog.cs"
            $started = Get-Date
            $launch = Start-Process -FilePath $entry.UninstallString.Trim('"') -Environment $environment -PassThru
            if (!$launch.WaitForExit(15000) -or $launch.ExitCode) { throw 'Settings launch failed' }
            $deadline = (Get-Date).AddSeconds(15)
            $closed = $false
            do {
                Start-Sleep -Milliseconds 200
                # NSIS may use a DOS short path. Identify the child by its actual bytes.
                foreach ($dialog in (Get-Process -Name Un -ErrorAction SilentlyContinue)) {
                    if (!$dialog.Path -or $dialog.StartTime -lt $started -or
                        (Get-FileHash -LiteralPath $dialog.Path).Hash -ne $engineHash) { continue }
                    if ([UninstallDialog]::Cancel($dialog.Id)) {
                        if (!$dialog.WaitForExit(10000)) { throw 'Uninstaller did not exit on cancel' }
                        $closed = $true
                        break
                    }
                }
            } until ($closed -or (Get-Date) -ge $deadline)
            if (!$closed) {
                Get-Process -Name Un,uninstall,uninstall-engine -ErrorAction SilentlyContinue |
                    Select-Object Id,Path,MainWindowTitle | Format-List | Out-Host
                throw 'Registered NSIS confirmation window not found'
            }
            if (!(Test-Path -LiteralPath $key) -or (Get-FileHash -LiteralPath $binary).Hash -ne $hash) {
                throw 'Cancel changed the installation'
            }
            Write-Output 'Verified Settings confirmation and cancellation with a 243-character TEMP'
        }
        $remove = Start-Process -FilePath $uninstall -ArgumentList '/S' -WindowStyle Hidden -Environment $environment -Wait -PassThru
        if ($remove.ExitCode -or (Test-Path -LiteralPath $binary,$key,$uninstall,$engine) -contains $true -or
            (Get-Content -LiteralPath $marker -Raw).Trim() -ne $ExpectedSid) {
            throw 'Removal failed or deleted user data'
        }
        Write-Output 'Verified NSIS removal and data retention with a 243-character TEMP'
    }
    foreach ($mode in '/S', '/S /UPDATE') {
        if ((Get-FileHash -LiteralPath $setup).Hash -ne $verified.'desktop/installer.exe') { throw 'x64 setup changed' }
        & "$PSScriptRoot/verify-publisher.ps1" -Candidate $setup
        Invoke-InstallerCheck $setup "$mode /D=$target"
        Test-InstalledPublishers
        $entry = Get-ItemProperty -LiteralPath $key
        if ($entry.DisplayVersion -ne $version) { throw "NSIS version mismatch for $mode" }
        if ($entry.InstallLocation.Trim('"') -ne $target) { throw "NSIS location mismatch for $mode" }
        $actual = (Get-FileHash -LiteralPath $binary -Algorithm SHA256).Hash
        if ($actual -ne $hash) { throw "NSIS $mode expected SHA256 $hash, found $actual" }
        Write-Output "Verified NSIS $mode $version SHA256 $hash"
    }
    try {
        # Check Windows HTTPS trust and connectivity in the same fresh profile as the app.
        $health = Invoke-WebRequest -Uri 'https://omniwright.in/auth/v1/session' -SkipHttpErrorCheck -MaximumRedirection 0 -TimeoutSec 20
        if ($health.StatusCode -ne 401) { throw 'Unexpected guest session response' }
        $env:OMNIWRIGHT_QA_EMAIL = $qa[0]
        $env:OMNIWRIGHT_QA_PASSWORD = $qa[1]
        $qa = $null
        node scripts/verify-modules-native.mjs --installed --release --software-gpu --live-download
        if ($LASTEXITCODE) { throw 'Installed desktop verification failed' }
    } finally {
        Remove-Item Env:OMNIWRIGHT_QA_EMAIL, Env:OMNIWRIGHT_QA_PASSWORD -ErrorAction SilentlyContinue
        Test-Removal -Interactive
    }
    # NSIS can install and remove the ARM64 payload on x64 without launching it.
    $arm = 'src-tauri/target/aarch64-pc-windows-msvc/release'
    $setup = (Resolve-Path -LiteralPath "$arm/bundle/nsis/Omniwright_$($version)_arm64-setup.exe").Path
    $hash = Get-ExpectedPayloadHash $arm 'desktop/omniwright-arm64.exe'
    if ((Get-FileHash -LiteralPath $setup).Hash -ne $verified.'desktop/installer-arm64.exe') { throw 'ARM64 setup changed' }
    & "$PSScriptRoot/verify-publisher.ps1" -Candidate $setup
    Invoke-InstallerCheck $setup "/S /D=$target"
    Test-InstalledPublishers
    try {
        if ((Get-FileHash -LiteralPath $binary).Hash -ne $hash) { throw 'ARM64 installer payload mismatch' }
        if ((Get-ItemProperty -LiteralPath $key).DisplayVersion -ne $version) { throw 'ARM64 version mismatch' }
    } finally {
        Test-Removal
    }
    if ((Test-Path -LiteralPath $binary) -or (Test-Path -LiteralPath $key)) { throw 'ARM64 removal failed' }
    Write-Output 'Verified ARM64 NSIS install, payload hash and removal'
    Stop-Transcript | Out-Null
} catch {
    Write-Output $_.Exception.Message
    throw
}
