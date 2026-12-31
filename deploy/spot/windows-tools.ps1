$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
$root='C:\OmniwrightCI'
New-Item -ItemType Directory -Path $root -Force | Out-Null
function Download($url,$path){
 for($attempt=1;$attempt -le 4;$attempt++){
  & curl.exe --fail --location --connect-timeout 20 --max-time 240 --silent --show-error --output $path $url
  if(!$LASTEXITCODE){return}
  if($attempt -eq 4){throw "Download failed ($LASTEXITCODE): $url"}
  Start-Sleep -Seconds (2 * $attempt)
 }
}
function Install($path,$arguments){$p=Start-Process -FilePath $path -ArgumentList $arguments -WindowStyle Hidden -Wait -PassThru; if($p.ExitCode -notin 0,3010,1641){throw "Installer failed: $path exit=$($p.ExitCode)"}}
function Assert-MicrosoftSigned($path){$sig=Get-AuthenticodeSignature $path; if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'Microsoft Corporation'){throw "Invalid Microsoft signature: $path"}}
 $psRelease=Invoke-RestMethod 'https://api.github.com/repos/PowerShell/PowerShell/releases/latest'
 $psAsset=$psRelease.assets | Where-Object name -match '^PowerShell-[0-9.]+-win-x64.zip$' | Select-Object -First 1
 if(!$psAsset){throw 'PowerShell x64 ZIP missing'}
 Download   $psAsset.browser_download_url "$root\powershell.zip"
 if($psAsset.digest -match '^sha256:(.+)$' -and (Get-FileHash "$root\powershell.zip" -Algorithm SHA256).Hash -ne $Matches[1]){throw 'PowerShell release checksum mismatch'}
 New-Item -ItemType Directory -Force 'C:\Program Files\PowerShell\7' | Out-Null
 tar.exe -xf "$root\powershell.zip" -C 'C:\Program Files\PowerShell\7'
 Assert-MicrosoftSigned 'C:\Program Files\PowerShell\7\pwsh.exe'
 $gitRelease=Invoke-RestMethod 'https://api.github.com/repos/git-for-windows/git/releases/latest'
 $gitAsset=$gitRelease.assets | Where-Object name -match '^Git-[0-9.]+-64-bit.exe$' | Select-Object -First 1
 if(!$gitAsset){throw 'Git Windows x64 installer missing'}
 Download $gitAsset.browser_download_url "$root\git.exe"
 if($gitAsset.digest -match '^sha256:(.+)$' -and (Get-FileHash "$root\git.exe" -Algorithm SHA256).Hash -ne $Matches[1]){throw 'Git release checksum mismatch'}
 Install "$root\git.exe" '/VERYSILENT /NORESTART /SP- /SUPPRESSMSGBOXES /o:PathOption=Cmd'
 Download 'https://aka.ms/vs/17/release/vs_buildtools.exe' "$root\vs_buildtools.exe"
 Assert-MicrosoftSigned "$root\vs_buildtools.exe"
 $components = '--quiet --wait --norestart --nocache --installPath C:\BuildTools --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended'
 if ($env:BUILD_TARGET -eq 'windows-x64') {
    $components += ' --add Microsoft.VisualStudio.Component.VC.Tools.ARM64 --add Microsoft.VisualStudio.Component.VC.Llvm.Clang'
 }
 Install "$root\vs_buildtools.exe" $components
 Download 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' "$root\webview2.exe"
 Assert-MicrosoftSigned "$root\webview2.exe"
 Install "$root\webview2.exe" '/silent /install'
 $env:RUSTUP_HOME="$root\rustup"; $env:CARGO_HOME="$root\cargo"
 [Environment]::SetEnvironmentVariable('RUSTUP_HOME',$env:RUSTUP_HOME,'Machine')
 [Environment]::SetEnvironmentVariable('CARGO_HOME',$env:CARGO_HOME,'Machine')
 Download 'https://static.rust-lang.org/rustup/archive/1.29.4/x86_64-pc-windows-msvc/rustup-init.exe' "$root\rustup-init.exe"
 $expected='0dc87b5146cae6cc2f7dd73ba0c44d5937cdbb50b3937d6a5bb3b9a8f303876b'
 if((Get-FileHash "$root\rustup-init.exe" -Algorithm SHA256).Hash -ne $expected){throw 'Rustup checksum mismatch'}
 # Match the Windows release toolchain and its compiled dependency cache.
 & "$root\rustup-init.exe" -y --default-host x86_64-pc-windows-msvc --default-toolchain 1.100.1 --profile minimal --component rustfmt --target wasm32-unknown-unknown
 if($LASTEXITCODE){throw 'Rust installation failed'}
 $machinePath=[Environment]::GetEnvironmentVariable('Path','Machine')
 $extra=@("$root\cargo\bin",'C:\Program Files\PowerShell\7','C:\Program Files\Git\cmd','C:\Program Files\nodejs','C:\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin','C:\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja')
 [Environment]::SetEnvironmentVariable('Path',(($extra+$machinePath.Split(';')|Select-Object -Unique)-join ';'),'Machine')
 $env:Path=[Environment]::GetEnvironmentVariable('Path','Machine')
"Disk free GB: $([math]::Round((Get-PSDrive C).Free/1GB))"

# Actions uses Git's tar for caches. Keep Windows tools first and let tar find gzip.
$gitBin='C:\Program Files\Git\usr\bin'
$env:Path+=";$gitBin"
& "$gitBin\tar.exe" --force-local -czf "$root\cache-check.tgz" -C $root tools.ps1
if($LASTEXITCODE){throw 'Git tar could not create an Actions cache archive'}
"PATH=$env:Path" | Out-File -FilePath $env:GITHUB_ENV -Encoding utf8 -Append

"$root\cargo\bin","C:\Program Files\PowerShell\7","C:\Program Files\Git\cmd","C:\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin","C:\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja" | Out-File -FilePath $env:GITHUB_PATH -Encoding utf8 -Append
"RUSTUP_HOME=$root\rustup","CARGO_HOME=$root\cargo" | Out-File -FilePath $env:GITHUB_ENV -Encoding utf8 -Append
