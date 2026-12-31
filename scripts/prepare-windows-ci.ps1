param([Parameter(Mandatory)][ValidateSet('arm64','assets')][string]$Task)
$ErrorActionPreference = 'Stop'
$result = Join-Path $env:RUNNER_TEMP "prepare-$Task.result"
try {
    if ($Task -eq 'arm64') {
        $installer = 'C:\OmniwrightCI\vs_buildtools.exe'
        $signature = Get-AuthenticodeSignature $installer
        if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'Microsoft Corporation') { throw 'Invalid build tools signature' }
        $setup = Start-Process -FilePath $installer -ArgumentList 'modify --installPath C:\BuildTools --quiet --wait --norestart --nocache --add Microsoft.VisualStudio.Component.VC.Tools.ARM64 --add Microsoft.VisualStudio.Component.VC.Llvm.Clang' -Wait -PassThru -WindowStyle Hidden
        if ($setup.ExitCode -notin 0,3010) { throw "ARM64 setup failed $($setup.ExitCode)" }
    } else {
        $env:CI_PRODUCT = 'all'
        npm.cmd run providers:catalog
        if ($LASTEXITCODE) { throw 'Provider catalog failed' }
        npm.cmd run build:prepared
        if ($LASTEXITCODE) { throw 'Desktop assets failed' }
        npx.cmd --no-install vite build --mode editor-ci
        if ($LASTEXITCODE) { throw 'Editor test bundle failed' }
    }
    'passed' | Set-Content -LiteralPath $result
} catch {
    'failed' | Set-Content -LiteralPath $result
    throw
}
