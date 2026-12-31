using System;
using System.Runtime.InteropServices;
using System.Text;

// A noninteractive desktop can have dialog windows without a visible MainWindowHandle.
public static class UninstallDialog
{
    private delegate bool WindowCallback(IntPtr window, IntPtr param);
    [DllImport("user32.dll")]
    private static extern bool EnumWindows(WindowCallback callback, IntPtr param);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll")]
    private static extern IntPtr GetDlgItem(IntPtr window, int id);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);

    public static bool Cancel(int processId)
    {
        bool closed = false;
        EnumWindows(delegate(IntPtr window, IntPtr param) {
            int owner;
            GetWindowThreadProcessId(window, out owner);
            if (owner != processId) return true;
            var title = new StringBuilder(256);
            GetWindowText(window, title, title.Capacity);
            if (title.ToString().Trim() != "Omniwright Uninstall" ||
                GetDlgItem(window, 1) == IntPtr.Zero || GetDlgItem(window, 2) == IntPtr.Zero)
                return true;
            closed = PostMessage(window, 0x0010 /* WM_CLOSE */, IntPtr.Zero, IntPtr.Zero);
            return !closed;
        }, IntPtr.Zero);
        return closed;
    }
}
