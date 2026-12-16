param([string]$jit,[string]$download,[string]$digest)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
$root='C:\OmniwrightCI'
New-Item -ItemType Directory -Path $root -Force | Out-Null
function Download($url,$path){ & curl.exe --fail --location --retry 3 --silent --show-error --output $path $url; if($LASTEXITCODE){throw "Download failed: $url"} }
[IO.File]::WriteAllBytes("$root\tools.ps1",[Convert]::FromBase64String("TOOLS_B64"))

$runner='C:\actions-runner'
Download $download "$root\runner.zip"
if((Get-FileHash "$root\runner.zip").Hash -ne $digest){throw "Runner checksum mismatch"}
New-Item -ItemType Directory -Force -Path $runner | Out-Null
tar.exe -xf "$root\runner.zip" -C $runner
if($LASTEXITCODE){throw 'Runner extraction failed'}
$action=New-ScheduledTaskAction -Execute "$env:WINDIR\System32\cmd.exe" -Argument ("/d /c C:\actions-runner\run.cmd --jitconfig "+$jit) -WorkingDirectory $runner
$principal=New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName OmniRunner -Action $action -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName OmniRunner
