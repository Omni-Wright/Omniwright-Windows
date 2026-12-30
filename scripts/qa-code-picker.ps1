param([Parameter(Mandatory)][int]$ProcessId,[Parameter(Mandatory)][string]$Fixture,[ValidateSet('Folder','Approve','Cancel','Export')][string]$Action='Folder')
$ErrorActionPreference = 'Stop'
$target = (Resolve-Path -LiteralPath $Fixture).Path
$root = (Resolve-Path -LiteralPath 'artifacts/qa').Path
if ($Action -eq 'Export') {
    if ((Split-Path -Leaf $target) -notmatch '^module-qa-[0-9a-f-]{36}$') { throw 'Wrong export fixture' }
} elseif ((Split-Path -Parent $target) -ne $root -or (Split-Path -Leaf $target) -notmatch '^code-test-[0-9a-f-]{36}(?:-用例)?$') { throw 'Wrong fixture' }
$app = Get-Process -Id $ProcessId
if (-not $app.Path.StartsWith("$root\", [StringComparison]::OrdinalIgnoreCase)) {throw 'Wrong application'}
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
$assemblies = @([System.Windows.Automation.AutomationElement].Assembly.Location,
    [System.Windows.Automation.ControlType].Assembly.Location,
    [System.Windows.Point].Assembly.Location)
Add-Type -ReferencedAssemblies $assemblies -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.Windows.Automation;
public static class FolderDialog {
    public delegate bool Visit(IntPtr h, IntPtr arg);
    [DllImport("user32.dll")] public static extern bool EnumWindows(Visit visit, IntPtr arg);
    [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr window,Visit visit,IntPtr arg);
    [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr h,out int pid);
    [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr h,StringBuilder name,int size);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern IntPtr SendMessage(IntPtr h,int m,IntPtr w,string s);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern IntPtr SendMessage(IntPtr h,int m,IntPtr w,StringBuilder s);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr h,int m,IntPtr w,IntPtr l);
    private static string Kind(IntPtr h){
        var name=new StringBuilder(128);
        GetClassName(h,name,name.Capacity);
        return name.ToString();
    }
    public static string LastControls;
    private static string Text(IntPtr window) {
        var value=new StringBuilder(1024);
        SendMessage(window,13,(IntPtr)value.Capacity,value);
        return value.ToString();
    }
    public static bool Confirm(int process, string path, int choice) {
        bool selected=false;
        EnumWindows(delegate(IntPtr dialog,IntPtr unused){
            int pid;
            GetWindowThreadProcessId(dialog,out pid);
            if(pid!=process || Kind(dialog)!="#32770" || !IsWindowVisible(dialog)) return true;
            LastControls="Title matched "+(Text(dialog)=="Copy image to Code")+" ";
            if(Text(dialog)!="Copy image to Code") return true;
            AutomationElement button=null;
            bool fixture=false;
            var root=AutomationElement.FromHandle(dialog);
            foreach(AutomationElement item in root.FindAll(TreeScope.Descendants,Condition.TrueCondition)) {
                var data=item.Current;
                if(data.ProcessId!=process) continue;
                if(data.Name.Contains(path+"\\image-"))fixture=true;
                if(data.ControlType==ControlType.Button) {
                    LastControls+="Button "+data.AutomationId+" ";
                    if(data.Name==(choice==1 ? "OK" : "Cancel"))button=item;
                }
            }
            LastControls+="Fixture matched "+fixture;
            if(fixture && button!=null) {
                ((InvokePattern)button.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
                selected=true;
            }
            return !selected;
        }, IntPtr.Zero);
        return selected;
    }
    public static bool Choose(int process, string path) {
        bool selected=false;
        EnumWindows(delegate(IntPtr dialog,IntPtr unused){
            int pid;
            GetWindowThreadProcessId(dialog,out pid);
            if(pid!=process || Kind(dialog)!="#32770" || !IsWindowVisible(dialog)) return true;
            IntPtr input=IntPtr.Zero,button=IntPtr.Zero;
            int inputs=0,buttons=0;
            LastControls="";
            EnumChildWindows(dialog,delegate(IntPtr h,IntPtr arg){
                int owner;
                GetWindowThreadProcessId(h,out owner);
                if(owner!=process || !IsWindowVisible(h))return true;
                int id=GetDlgCtrlID(h);
                string type=Kind(h);
                LastControls+=type+" "+id+" ";
                if(type=="Edit" && (id==1148 || id==1152 || id==1001)) {input=h;inputs++;}
                if(type=="Button" && id==1) {button=h;buttons++;}
                return true;
            }, IntPtr.Zero);
            if(inputs!=1 || buttons!=1)return true;
            SendMessage(input,12,IntPtr.Zero,path);
            var readBack=new StringBuilder(1024);
            SendMessage(input,13,(IntPtr)readBack.Capacity,readBack);
            if(readBack.ToString()!=path) return true;
            selected=PostMessage(button,245,IntPtr.Zero,IntPtr.Zero);
            return !selected;
        }, IntPtr.Zero);
        return selected;
    }
}
"@
$stop = [DateTime]::UtcNow.AddSeconds(18)
while ([DateTime]::UtcNow -lt $stop) {
    if ($app.HasExited) {throw 'QA process exited'}
    if ($Action -in 'Folder','Export') {
        if ([FolderDialog]::Choose($ProcessId,$target)) {exit 0}
    } else {
        $choice = if ($Action -eq 'Approve') {1} else {2}
        if ([FolderDialog]::Confirm($ProcessId,$target,$choice)) {exit 0}
    }
    Start-Sleep -Milliseconds 200
}
Write-Output ([FolderDialog]::LastControls)
throw 'No single owned folder picker found'
