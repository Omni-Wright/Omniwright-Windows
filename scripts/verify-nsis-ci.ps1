$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or
    $env:GITHUB_REPOSITORY -cne 'Omni-Wright/Omniwright-Windows' -or
    ![Security.Principal.WindowsIdentity]::GetCurrent().IsSystem) {
    throw 'NSIS lifecycle requires an isolated Windows Spot runner'
}
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Prompt Router'
$target = Join-Path $env:RUNNER_TEMP 'Omniwright-test'
if ((Test-Path -LiteralPath $key) -or (Test-Path -LiteralPath $target)) {
    throw 'Refusing to replace an existing installation'
}
$release = 'src-tauri/target/x86_64-pc-windows-msvc/release'
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$setup = (Resolve-Path -LiteralPath "$release/bundle/nsis/Omniwright_$($version)_x64-setup.exe").Path
$hash = (Get-FileHash -LiteralPath "$release/omniwright.exe").Hash
$binary = Join-Path $target 'omniwright.exe'
$uninstall = Join-Path $target 'uninstall.exe'
function Invoke-InstallerCheck($Path, $Arguments) {
    $process = Start-Process -FilePath $Path -ArgumentList $Arguments -WindowStyle Hidden -PassThru -Wait
    if ($process.ExitCode -ne 0) { throw "Installer returned $($process.ExitCode)" }
}
foreach ($mode in '/S', '/S /UPDATE') {
    Invoke-InstallerCheck $setup "$mode /D=$target"
    $entry = Get-ItemProperty -LiteralPath $key
    if ($entry.DisplayVersion -ne $version -or $entry.InstallLocation.Trim('"') -ne $target -or
        (Get-FileHash -LiteralPath $binary).Hash -ne $hash) {
        throw 'Unexpected installed version, location or executable'
    }
    Write-Output "Verified NSIS $mode $version SHA256 $hash"
}
try {
    node scripts/verify-modules-native.mjs --installed --release --software-gpu --live-download
    if ($LASTEXITCODE) { throw 'Installed desktop verification failed' }
} finally {
    Invoke-InstallerCheck $uninstall '/S'
    if ((Test-Path -LiteralPath $binary) -or (Test-Path -LiteralPath $key)) {
        throw 'NSIS left the application or registration installed'
    }
    Write-Output 'Verified NSIS removal'
}
