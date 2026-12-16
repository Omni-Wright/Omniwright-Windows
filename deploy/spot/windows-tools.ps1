$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
$root='C:\OmniwrightCI'
New-Item -ItemType Directory -Path $root -Force | Out-Null
function Download($url,$path){ & curl.exe --fail --location --retry 3 --silent --show-error --output $path $url; if($LASTEXITCODE){throw "Download failed: $url"} }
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
 Install "$root\vs_buildtools.exe" '--quiet --wait --norestart --nocache --installPath C:\BuildTools --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended'
 Download 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' "$root\webview2.exe"
 Assert-MicrosoftSigned "$root\webview2.exe"
 Install "$root\webview2.exe" '/silent /install'
 $env:RUSTUP_HOME="$root\rustup"; $env:CARGO_HOME="$root\cargo"
 [Environment]::SetEnvironmentVariable('RUSTUP_HOME',$env:RUSTUP_HOME,'Machine')
 [Environment]::SetEnvironmentVariable('CARGO_HOME',$env:CARGO_HOME,'Machine')
 Download 'https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe' "$root\rustup-init.exe"
 Download 'https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe.sha256' "$root\rustup-init.sha256"
 $expected=(Get-Content "$root\rustup-init.sha256" -Raw).Trim().Split(' ')[0]
 if((Get-FileHash "$root\rustup-init.exe" -Algorithm SHA256).Hash -ne $expected){throw 'Rustup checksum mismatch'}
 & "$root\rustup-init.exe" -y --default-host x86_64-pc-windows-msvc --default-toolchain stable --profile minimal --component rustfmt --target wasm32-unknown-unknown
 if($LASTEXITCODE){throw 'Rust installation failed'}
 $machinePath=[Environment]::GetEnvironmentVariable('Path','Machine')
 $extra=@("$root\cargo\bin",'C:\Program Files\PowerShell\7','C:\Program Files\Git\cmd','C:\Program Files\nodejs','C:\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin','C:\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja')
 [Environment]::SetEnvironmentVariable('Path',(($extra+$machinePath.Split(';')|Select-Object -Unique)-join ';'),'Machine')
 $env:Path=[Environment]::GetEnvironmentVariable('Path','Machine')
if(!(Get-Command aws -ErrorAction SilentlyContinue)){
 $msi=Join-Path $env:TEMP 'Omniwright-AWSCLIV2.msi'
 & curl.exe --fail --location --retry 2 --silent --show-error --output $msi 'https://awscli.amazonaws.com/AWSCLIV2.msi'
 if($LASTEXITCODE){throw 'AWS CLI download failed'}
 $sig=Get-AuthenticodeSignature $msi
 if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'Amazon Web Services'){throw "AWS CLI signature check failed: $($sig.Status), $($sig.SignerCertificate.Subject)"}
 $install=Start-Process -FilePath msiexec.exe -ArgumentList @('/i',$msi,'/quiet','/norestart') -WindowStyle Hidden -Wait -PassThru
 if($install.ExitCode -notin 0,3010){throw "AWS CLI install failed: $($install.ExitCode)"}
}
& 'C:\Program Files\Amazon\AWSCLIV2\aws.exe' --version
"Disk free GB: $([math]::Round((Get-PSDrive C).Free/1GB))"

# Actions uses Git's tar for caches. Keep Windows tools first and let tar find gzip.
$gitBin='C:\Program Files\Git\usr\bin'
$env:Path+=";$gitBin"
& "$gitBin\tar.exe" --force-local -czf "$root\cache-check.tgz" -C $root tools.ps1
if($LASTEXITCODE){throw 'Git tar could not create an Actions cache archive'}
"PATH=$env:Path" | Out-File -FilePath $env:GITHUB_ENV -Encoding utf8 -Append

"$root\cargo\bin","C:\Program Files\PowerShell\7","C:\Program Files\Git\cmd","C:\Program Files\Amazon\AWSCLIV2","C:\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin","C:\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja" | Out-File -FilePath $env:GITHUB_PATH -Encoding utf8 -Append
"RUSTUP_HOME=$root\rustup","CARGO_HOME=$root\cargo" | Out-File -FilePath $env:GITHUB_ENV -Encoding utf8 -Append
