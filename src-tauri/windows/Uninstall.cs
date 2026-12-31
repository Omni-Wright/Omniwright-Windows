using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

[assembly: System.Reflection.AssemblyProduct("Omniwright")]
[assembly: System.Reflection.AssemblyTitle("Uninstall Omniwright")]

internal static class Uninstall
{
    private static int Main(string[] args)
    {
        bool silent = false;
        try
        {
            string directory = Path.GetDirectoryName(Application.ExecutablePath);
            string flags = "";
            foreach (string arg in args)
            {
                // Setup waits for an in-place uninstall. Never accept a caller's target directory.
                if (arg.StartsWith("_?=", StringComparison.Ordinal))
                {
                    flags += " _?=" + directory;
                    break;
                }
                if (arg != "/S" && arg != "/P" && arg != "/UPDATE") return 2;
                if (arg == "/S" || arg == "/P") silent = true;
                flags += " " + arg;
            }

            // NSIS copies itself and extracts plugins before un.onInit can repair a bad TEMP.
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (String.IsNullOrEmpty(local)) throw new IOException("Local AppData is unavailable.");
            string temp = Path.Combine(local, "Temp", "Omniwright-" + Path.GetRandomFileName());
            Directory.CreateDirectory(temp);
            var start = new ProcessStartInfo(Path.Combine(directory, "uninstall-engine.exe"), flags.TrimStart()) {
                WorkingDirectory = temp,
                UseShellExecute = false
            };
            start.EnvironmentVariables["TEMP"] = temp;
            start.EnvironmentVariables["TMP"] = temp;
            using (var engine = Process.Start(start))
            {
                engine.WaitForExit();
                return engine.ExitCode;
            }
        }
        catch (Exception error)
        {
            if (!silent) MessageBox.Show("Unable to open the Omniwright uninstaller.\n" + error.Message +
                "\nReinstall Omniwright in the same folder to repair it.", "Omniwright", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 2;
        }
    }
}
