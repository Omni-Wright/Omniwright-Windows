; The framework compiler ships with Windows. AnyCPU works for both installers.
!tempfile OMNI_UNINSTALL_LAUNCHER
!system '"$%SystemRoot%\Microsoft.NET\Framework\v4.0.30319\csc.exe" /nologo /target:winexe /platform:anycpu /optimize+ /out:"${OMNI_UNINSTALL_LAUNCHER}" "${__FILEDIR__}\Uninstall.cs"' = 0
