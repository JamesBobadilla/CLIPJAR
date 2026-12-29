// ClipJar.exe: starts the converter without a console window and reports startup problems.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

[assembly: AssemblyTitle("ClipJar")]
[assembly: AssemblyProduct("ClipJar")]

// The Windows folder window, the same one other apps use. Only the calls needed here are spelled out.
[ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class FileOpenDialog { }

[ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IShellItem
{
    void BindToHandler(); void GetParent();
    void GetDisplayName(uint form, [MarshalAs(UnmanagedType.LPWStr)] out string name);
}

[ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IFileOpenDialog
{
    [PreserveSig] int Show(IntPtr owner);
    void SetFileTypes(); void SetFileTypeIndex(); void GetFileTypeIndex(); void Advise(); void Unadvise();
    void SetOptions(uint options); void GetOptions(out uint options);
    void SetDefaultFolder(IShellItem item); void SetFolder(IShellItem item);
    void GetFolder(); void GetCurrentSelection(); void SetFileName(); void GetFileName();
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
    void SetFileNameLabel(); void GetResult(out IShellItem item);
}

static class Launcher
{
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr context, [MarshalAs(UnmanagedType.LPStruct)] Guid id, out IShellItem item);

    /// Prints the chosen folder, or nothing if the window was closed.
    static void PickFolder(string startIn)
    {
        var dialog = (IFileOpenDialog)new FileOpenDialog();
        uint options;
        dialog.GetOptions(out options);
        dialog.SetOptions(options | 0x20 | 0x40); // folders only, and only real ones on disk
        dialog.SetTitle("Choose where ClipJar saves files");
        dialog.SetOkButtonLabel("Save here");
        try
        {
            IShellItem start;
            SHCreateItemFromParsingName(startIn, IntPtr.Zero, typeof(IShellItem).GUID, out start);
            dialog.SetFolder(start);
        }
        catch (Exception) { } // the old folder is gone: start wherever Windows likes

        // An unseen window on top of everything, so the dialog can't open behind ClipJar.
        using (var owner = new Form { ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None, Opacity = 0, TopMost = true, StartPosition = FormStartPosition.CenterScreen, Width = 1, Height = 1 })
        {
            owner.Show();
            owner.Activate();
            if (dialog.Show(owner.Handle) != 0) return;
        }
        IShellItem result;
        string path;
        dialog.GetResult(out result);
        result.GetDisplayName(0x80058000, out path);
        byte[] bytes = new UTF8Encoding(false).GetBytes(path);
        using (Stream output = Console.OpenStandardOutput()) output.Write(bytes, 0, bytes.Length);
    }

    static string FindNode()
    {
        string dirs = Environment.GetEnvironmentVariable("ProgramFiles") + "\\nodejs;" + Environment.GetEnvironmentVariable("PATH");
        foreach (string dir in dirs.Split(';'))
        {
            try
            {
                string file = Path.Combine(dir.Trim().Trim('"'), "node.exe");
                if (dir.Trim().Length > 0 && File.Exists(file)) return file;
            }
            catch (ArgumentException) { }
        }
        return null;
    }

    static void Fail(string text)
    {
        MessageBox.Show(text, "ClipJar", MessageBoxButtons.OK, MessageBoxIcon.Error);
    }

    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length > 0 && args[0] == "--pick-folder")
        {
            try { PickFolder(args.Length > 1 ? args[1] : ""); return 0; }
            catch (Exception) { return 1; }
        }
        Run();
        return 0;
    }

    static void Run()
    {
        string node = FindNode();
        if (node == null)
        {
            Fail("ClipJar needs Node.js. Install it from nodejs.org, then open the app again.");
            return;
        }
        var start = new ProcessStartInfo(node, "server.mjs --window");
        start.WorkingDirectory = AppDomain.CurrentDomain.BaseDirectory;
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.RedirectStandardError = true;
        try
        {
            using (Process app = Process.Start(start))
            {
                string errors = app.StandardError.ReadToEnd();
                app.WaitForExit();
                if (app.ExitCode != 0) Fail("The app couldn't keep running.\n\n" + errors.Trim());
            }
        }
        catch (Exception e) { Fail("The app couldn't start.\n\n" + e.Message); }
    }
}
