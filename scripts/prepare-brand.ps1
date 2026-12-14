$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$brandRoot = Split-Path -Parent $PSScriptRoot
$brandOutput = Join-Path $brandRoot 'public/brand'
New-Item -ItemType Directory -Force -Path $brandOutput | Out-Null
# Crop transparent padding for UI use; preserve the supplied artwork and originals.
foreach ($asset in @(
  @{ Source = 'Black Omniwright monogram on transparency.png'; Target = 'monogram.png' },
  @{ Source = 'Transparent Omniwright logo lockup.png'; Target = 'lockup.png' }
)) {
  $source = [System.Drawing.Bitmap]::FromFile((Join-Path $brandRoot ('LOGO/' + $asset.Source)))
  try {
    $left = $source.Width; $top = $source.Height; $right = 0; $bottom = 0
    for ($y = 0; $y -lt $source.Height; $y++) {
      for ($x = 0; $x -lt $source.Width; $x++) {
        if ($source.GetPixel($x, $y).A -gt 100) {
          $left = [Math]::Min($left, $x); $top = [Math]::Min($top, $y)
          $right = [Math]::Max($right, $x); $bottom = [Math]::Max($bottom, $y)
        }
      }
    }
    if ($right -le $left -or $bottom -le $top) { throw 'Brand asset has no visible artwork.' }
    $rect = [System.Drawing.Rectangle]::new($left, $top, $right - $left + 1, $bottom - $top + 1)
    $cropped = $source.Clone($rect, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    try { $cropped.Save((Join-Path $brandOutput $asset.Target), [System.Drawing.Imaging.ImageFormat]::Png) }
    finally { $cropped.Dispose() }
  } finally { $source.Dispose() }
}
Write-Output 'Prepared Omniwright artwork from LOGO.'
