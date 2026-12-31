# Build a submission bundle from the two tested installers without running setup.
[CmdletBinding(DefaultParameterSetName='Store')]
param(
    [Parameter(Mandatory)][string]$ReleaseDirectory,
    [string]$SevenZip = "$env:ProgramFiles\7-Zip\7z.exe",
    [Parameter(Mandatory,ParameterSetName='Test')][switch]$TestOnly,
    [Parameter(Mandatory,ParameterSetName='Store')][ValidatePattern('^[a-zA-Z0-9.-]{3,50}$')][string]$IdentityName,
    [Parameter(Mandatory,ParameterSetName='Store')][ValidatePattern('^CN=.+$')][string]$Publisher,
    [Parameter(Mandatory,ParameterSetName='Store')][ValidateNotNullOrEmpty()][string]$PublisherDisplayName
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -LiteralPath "$root/package.json" -Raw | ConvertFrom-Json).version
if ($PSCmdlet.ParameterSetName -eq 'Test') {
    if (!$TestOnly) { throw 'Specify -TestOnly for local validation' }
    $IdentityName = 'Omniwright.PackagingTest'
    $Publisher = 'CN=Omniwright Packaging Test'
    $PublisherDisplayName = 'Omniwright Packaging Test'
    $release = Get-Content -LiteralPath "$ReleaseDirectory/release.json" -Raw | ConvertFrom-Json
    $version = $release.version
} else {
    $release = Invoke-RestMethod "https://omniwright.in/api/v1/releases/windows/$version" -MaximumRedirection 0 -TimeoutSec 30
}
if ($release.api -ne 1 -or $release.product -cne 'windows' -or $release.version -cne $version -or
    $release.signing -cnotin 'signed','unsigned' -or
    $version -notmatch '^(0|[1-9]\d{0,4})\.\d\.(0|[1-9]\d?)$' -or $release.downloads.Count -ne 2) {
    throw 'A Windows release with both architectures is required'
}
# The Store reserves revision zero and disallows major zero.
$v = [version]$version
if ($v.Major -ge 65535) { throw 'Store version overflow' }
$storeVersion = "$($v.Major + 1).$($v.Minor).$($v.Build).0"
$makeAppx = Get-ChildItem -Path "$([Environment]::GetFolderPath('ProgramFilesX86'))\Windows Kits\10\bin\*\x64\makeappx.exe" |
    Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
if (!$makeAppx -or !(Test-Path -LiteralPath $SevenZip -PathType Leaf)) { throw 'Install Windows SDK and specify a trusted 7z.exe with -SevenZip' }
function Invoke-MakeAppx {
    & $makeAppx.FullName @args /no
    if ($LASTEXITCODE) { throw "MakeAppx failed during $($args[0])" }
}
function Test-ReleasePublisher($Path) {
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    if ($release.signing -ceq 'signed') {
        if ($signature.Status -ne 'Valid' -or !$signature.TimeStamperCertificate -or
            !$release.publisher -or $signature.SignerCertificate.Subject -cne $release.publisher) {
            throw 'Invalid Windows publisher or timestamp'
        }
    } elseif ($signature.Status -ne 'NotSigned') { throw 'Unexpected signature on an unsigned release' }
    return $signature.Status.ToString()
}

$label = if ($TestOnly) { 'TEST-ONLY' } else { 'SUBMISSION' }
$out = Join-Path $root "artifacts/store/$label-$version-$([guid]::NewGuid().ToString('N'))"
$packages = New-Item -ItemType Directory -Path "$out/packages" -Force
Add-Type -AssemblyName System.Drawing
$source = [Drawing.Image]::FromFile("$root/src-tauri/icons/icon.png")
try {
    $assets = New-Item -ItemType Directory -Path "$out/Assets"
    foreach ($size in 44,50,150) {
        $icon = [Drawing.Bitmap]::new($source, $size, $size)
        try { $icon.Save("$assets\Logo$size.png", [Drawing.Imaging.ImageFormat]::Png) }
        finally { $icon.Dispose() }
    }
} finally { $source.Dispose() }

$hashes = @{}
$inputs = @{}
foreach ($arch in 'x64','arm64') {
    $suffix = if ($arch -eq 'arm64') { '-arm64' } else { '' }
    $file = "Omniwright-Windows-$version$suffix.exe"
    $entry = @($release.downloads | Where-Object architecture -CEQ $arch)
    $installer = Get-Item -LiteralPath "$ReleaseDirectory/$file"
    if ($entry.Count -ne 1 -or $entry[0].format -cne 'exe' -or
        $entry[0].url -cne "/modules/downloads/windows/$version/$file" -or
        $entry[0].bytes -ne $installer.Length -or $entry[0].sha256 -cnotmatch '^[a-f0-9]{64}$' -or
        (Get-FileHash -LiteralPath $installer.FullName -Algorithm SHA256).Hash -ne $entry[0].sha256) {
        throw "Unverified $arch installer"
    }
    $inputs[$arch] = [ordered]@{ file=$file; sha256=$entry[0].sha256; installerSignature=(Test-ReleasePublisher $installer.FullName) }
    $stage = New-Item -ItemType Directory -Path "$out/$arch"
    & $SevenZip x -tnsis -bd -y "-o$stage" $installer.FullName 'omniwright.exe' 'provider-catalog.json' 'THIRD_PARTY_NOTICES.txt' 'licenses\*' | Out-Null
    if ($LASTEXITCODE) { throw "Failed to read $file" }
    $exe = Get-Item -LiteralPath "$stage/omniwright.exe"
    $inputs[$arch].appSignature = Test-ReleasePublisher $exe.FullName
    $image = [IO.File]::ReadAllBytes($exe.FullName)
    $pe = [BitConverter]::ToInt32($image, 0x3c)
    $machine = if ($arch -eq 'arm64') { 0xaa64 } else { 0x8664 }
    if ($exe.VersionInfo.ProductVersion -cne $version -or [BitConverter]::ToUInt32($image, $pe) -ne 0x4550 -or
        [BitConverter]::ToUInt16($image, $pe + 4) -ne $machine) { throw "Wrong $arch executable or version" }
    $catalog = Get-Content -LiteralPath "$stage/provider-catalog.json" -Raw | ConvertFrom-Json
    # Both hosts currently use the same x64 provider tools. The host architecture is verified above.
    if ($catalog.platform -cne 'windows-x64' -or $catalog.schemaVersion -ne 1 -or $catalog.providers.Count -ne 3 -or
        !(Test-Path -LiteralPath "$stage/THIRD_PARTY_NOTICES.txt" -PathType Leaf) -or
        !(Test-Path -LiteralPath "$stage/licenses/filmcraft/NOTICE" -PathType Leaf) -or
        (Get-ChildItem -LiteralPath $stage -Recurse -File | Where-Object { $_.Extension -in '.exe','.dll','.cmd','.ps1','.bat' }).Count -ne 1) {
        throw "Unexpected $arch package contents"
    }
    $hashes[$arch] = (Get-FileHash -LiteralPath $exe.FullName).Hash
    Copy-Item -LiteralPath $assets.FullName -Destination "$stage/Assets" -Recurse
    $manifest = @"
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
         xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
         xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
         IgnorableNamespaces="uap rescap">
  <Identity Name="$IdentityName" Publisher="$([Security.SecurityElement]::Escape($Publisher))" Version="$storeVersion" ProcessorArchitecture="$arch" />
  <Properties>
    <DisplayName>Omniwright</DisplayName>
    <PublisherDisplayName>$([Security.SecurityElement]::Escape($PublisherDisplayName))</PublisherDisplayName>
    <Logo>Assets\Logo50.png</Logo>
  </Properties>
  <Dependencies><TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.17763.0" MaxVersionTested="10.0.26100.0" /></Dependencies>
  <Resources><Resource Language="en-US" /></Resources>
  <Applications>
    <Application Id="Omniwright" Executable="omniwright.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements DisplayName="Omniwright" Description="Omniwright desktop workspace"
        Square150x150Logo="Assets\Logo150.png" Square44x44Logo="Assets\Logo44.png" BackgroundColor="transparent" />
    </Application>
  </Applications>
  <Capabilities><rescap:Capability Name="runFullTrust" /></Capabilities>
</Package>
"@
    Set-Content -LiteralPath "$stage/AppxManifest.xml" -Value $manifest -Encoding UTF8
    Invoke-MakeAppx pack /d $stage.FullName /p "$packages/Omniwright-$arch.msix"
}
$bundle = "$out/Omniwright-$version-$label.msixbundle"
Invoke-MakeAppx bundle /bv $storeVersion /d $packages.FullName /p $bundle
Invoke-MakeAppx unbundle /p $bundle /d "$out/roundtrip"
foreach ($arch in 'x64','arm64') {
    $check = "$out/roundtrip/$arch"
    Invoke-MakeAppx unpack /p "$out/roundtrip/Omniwright-$arch.msix" /d $check
    $xml = [xml](Get-Content -LiteralPath "$check/AppxManifest.xml" -Raw)
    if ($xml.Package.Identity.ProcessorArchitecture -cne $arch -or $xml.Package.Identity.Name -cne $IdentityName -or
        $xml.Package.Identity.Version -ne $storeVersion -or $xml.Package.Identity.Publisher -cne $Publisher -or
        (Get-FileHash -LiteralPath "$check/omniwright.exe").Hash -ne $hashes[$arch]) {
        throw "Bundle readback failed for $arch"
    }
}
[ordered]@{ purpose=$label; version=$version; build=$release.build; storeVersion=$storeVersion; identity=$IdentityName;
    inputs=$inputs; payloads=$hashes; bundleSHA256=(Get-FileHash -LiteralPath $bundle).Hash; signed=$false;
    roundTripVerified=$true; installationTested=$false } |
    ConvertTo-Json -Depth 4 | Set-Content -LiteralPath "$out/verification.json" -Encoding UTF8
Write-Output "Verified unsigned $label bundle. Do not distribute or sideload. $bundle"
