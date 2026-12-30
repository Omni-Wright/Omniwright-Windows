param([Parameter(Mandatory)][string]$Candidate)
$ErrorActionPreference = 'Stop'
if ($env:OMNIWRIGHT_WINDOWS_RELEASE -ceq 'unsigned') {
    if ((Get-AuthenticodeSignature -LiteralPath $Candidate).Status -ne 'NotSigned') {
        throw 'Expected an unsigned Windows artifact'
    }
    return
}
$pin = $env:OMNIWRIGHT_CERT_THUMBPRINT
$publisher = $env:OMNIWRIGHT_PUBLISHER_SUBJECT
if ($pin -notmatch '^[a-fA-F0-9]{40}$' -or [string]::IsNullOrWhiteSpace($publisher)) {
    throw 'Missing approved signing certificate or publisher subject'
}
$signature = Get-AuthenticodeSignature -LiteralPath $Candidate
if ($signature.Status -ne 'Valid' -or !$signature.TimeStamperCertificate -or
    $signature.SignerCertificate.Thumbprint -ne $pin -or
    $signature.SignerCertificate.Subject -cne $publisher) {
    throw 'Windows publisher, timestamp or signature verification failed'
}
$tool = Get-ChildItem -Path "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" |
    Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
if (!$tool) { throw 'Windows SDK SignTool required for all-signature verification' }
& $tool.FullName verify /pa /all /tw $Candidate | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Windows SDK rejected the signed release' }
