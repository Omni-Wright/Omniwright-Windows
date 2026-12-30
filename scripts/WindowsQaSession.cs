using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;

// Own the disposable user's profile for exactly the lifetime of the QA process.
// Task Scheduler can retain the registry hive after its task has been removed.
public sealed class WindowsQaSession : IDisposable
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct ProfileInfo {
        public int size, flags;
        public string user, path, defaultPath, server, policy;
        public IntPtr hive;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct StartupInfo {
        public int size;
        public string reserved, desktop, title;
        public int x, y, width, height, cols, rows, fill, flags;
        public short show, reservedSize;
        public IntPtr reservedData, stdin, stdout, stderr;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo {
        public IntPtr process, thread;
        public int processId, threadId;
    }
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool LogonUser(string user, string domain, string password, int type, int provider, out IntPtr token);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool LoadUserProfile(IntPtr token, ref ProfileInfo info);
    [DllImport("userenv.dll", SetLastError = true)]
    static extern bool UnloadUserProfile(IntPtr token, IntPtr hive);
    [DllImport("userenv.dll", SetLastError = true)]
    static extern bool CreateEnvironmentBlock(out IntPtr block, IntPtr token, bool inherit);
    [DllImport("userenv.dll")]
    static extern bool DestroyEnvironmentBlock(IntPtr block);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcessAsUser(IntPtr token, string exe, StringBuilder command,
        IntPtr processSecurity, IntPtr threadSecurity, bool inherit, int flags,
        IntPtr environment, string directory, ref StartupInfo startup, out ProcessInfo process);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(IntPtr process, out int code);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    IntPtr token, process, hive;
    static void Check(bool success) {
        if (!success) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    public void Start(string name, string sid, string password, string exe, string arguments, string directory) {
        if (!WindowsIdentity.GetCurrent().IsSystem || !System.Text.RegularExpressions.Regex.IsMatch(name, "^owqa[0-9a-f]{12}$"))
            throw new InvalidOperationException("Expected an isolated QA account");
        Check(LogonUser(name, ".", password, 4 /* batch */, 0, out token));
        using (var identity = new WindowsIdentity(token))
            if (identity.User.Value != sid) throw new InvalidOperationException("Unexpected QA identity");
        var profile = new ProfileInfo { size = Marshal.SizeOf(typeof(ProfileInfo)), flags = 1, user = name };
        Check(LoadUserProfile(token, ref profile));
        hive = profile.hive;
        IntPtr environment;
        Check(CreateEnvironmentBlock(out environment, token, false));
        try {
            var startup = new StartupInfo { size = Marshal.SizeOf(typeof(StartupInfo)), desktop = "" };
            var command = new StringBuilder("\"" + exe + "\" " + arguments);
            ProcessInfo child;
            Check(CreateProcessAsUser(token, exe, command, IntPtr.Zero, IntPtr.Zero, false,
                0x08000400 /* no window, Unicode environment */, environment, directory, ref startup, out child));
            process = child.process;
            CloseHandle(child.thread);
        } finally { DestroyEnvironmentBlock(environment); }
    }
    public int Wait(uint milliseconds) {
        uint result = WaitForSingleObject(process, milliseconds);
        if (result == 258) throw new TimeoutException("Installed desktop checks timed out");
        Check(result == 0);
        int code;
        Check(GetExitCodeProcess(process, out code));
        return code;
    }
    public void Dispose() {
        try {
            if (process != IntPtr.Zero) CloseHandle(process);
            if (hive != IntPtr.Zero) Check(UnloadUserProfile(token, hive));
        } finally {
            if (token != IntPtr.Zero) CloseHandle(token);
            process = hive = token = IntPtr.Zero;
        }
    }
}
