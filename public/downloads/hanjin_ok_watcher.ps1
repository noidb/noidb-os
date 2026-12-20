# NOID-B: press OK on the Hanjin (OZ) Windows print dialog automatically (v2).
# Safety: acts ONLY on a visible dialog titled "print" (Korean) that shows the printer name SEWOO.
# v2: single instance, 3 different click methods tried in turn (max 3 tries per dialog), safe log writing.
$log = Join-Path $PSScriptRoot 'hanjin_ok_watcher.log'
function Log($m){ try { [IO.File]::AppendAllText($log, ("[{0}] {1}`r`n" -f (Get-Date -Format 'HH:mm:ss'), $m), [Text.Encoding]::UTF8) } catch {} }
$mutex = New-Object System.Threading.Mutex($false, 'NoidbHanjinOkWatcher')
if (-not $mutex.WaitOne(0)) { exit }
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;
public class HjW {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h, int m, IntPtr w, StringBuilder l);
  [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, int m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, int m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(int f, int dx, int dy, int d, int e);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte sc, int f, int e);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  public static uint DlgPid(){ uint p; GetWindowThreadProcessId(Dlg, out p); return p; }
  public static bool DlgIsFore(){ return GetForegroundWindow()==Dlg; }
  public static string OkRect(){ RECT r; GetWindowRect(Ok, out r); return r.Left+","+r.Top+","+r.Right+","+r.Bottom; }
  public static IntPtr Dlg = IntPtr.Zero;
  public static IntPtr Ok = IntPtr.Zero;
  static string Cls(IntPtr h){ var sb=new StringBuilder(256); GetClassName(h,sb,256); return sb.ToString(); }
  static string Txt(IntPtr h){
    int n=(int)SendMessage(h,0xE,IntPtr.Zero,IntPtr.Zero);
    if(n<=0||n>500) return "";
    var sb=new StringBuilder(n+2); SendMessage(h,0xD,(IntPtr)(n+1),sb); return sb.ToString();
  }
  public static bool Find(){
    Dlg=IntPtr.Zero; Ok=IntPtr.Zero;
    EnumWindows(delegate(IntPtr h, IntPtr l){
      if(!IsWindowVisible(h)) return true;
      if(Cls(h)!="#32770") return true;
      if(Txt(h)!="인쇄") return true;
      bool sewoo=false; IntPtr ok=IntPtr.Zero;
      EnumChildWindows(h, delegate(IntPtr c, IntPtr l2){
        string t=Txt(c);
        if(t.IndexOf("SEWOO", StringComparison.OrdinalIgnoreCase)>=0) sewoo=true;
        if(Cls(c)=="Button" && (t.StartsWith("확인") || t=="OK")) ok=c;
        return true;
      }, IntPtr.Zero);
      if(sewoo && ok!=IntPtr.Zero){ Dlg=h; Ok=ok; return false; }
      return true;
    }, IntPtr.Zero);
    return Dlg!=IntPtr.Zero;
  }
  public static void ClickWm(){ PostMessage(Dlg, 0x111, (IntPtr)GetDlgCtrlID(Ok), Ok); }
  public static void ClickMouse(){
    SetForegroundWindow(Dlg); Thread.Sleep(200);
    RECT r; GetWindowRect(Ok, out r);
    SetCursorPos((r.Left+r.Right)/2, (r.Top+r.Bottom)/2); Thread.Sleep(100);
    mouse_event(0x2,0,0,0,0); Thread.Sleep(60); mouse_event(0x4,0,0,0,0);
  }
  public static void PressEnter(){
    SetForegroundWindow(Dlg); Thread.Sleep(200);
    keybd_event(0x0D,0,0,0); Thread.Sleep(60); keybd_event(0x0D,0,2,0);
  }
}
"@
[void][HjW]::SetProcessDPIAware()
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Log ("watcher v3 started (admin={0})" -f $isAdmin)
$present = $false; $attempt = 0
while ($true) {
  try {
    if ([HjW]::Find()) {
      if (-not $present) {
        $present = $true; $attempt = 0
        $dpid = [HjW]::DlgPid(); $info = '?'
        try { $pp = Get-Process -Id $dpid -ErrorAction Stop; $info = $pp.ProcessName; try { $null = $pp.MainModule.FileName } catch { $info += ' (no access: elevated?)' } } catch {}
        Log ("print dialog found: owner={0} pid={1} okRect={2}" -f $info, $dpid, [HjW]::OkRect())
      }
      if ($attempt -lt 3) {
        $attempt++
        switch ($attempt) { 1 { [HjW]::ClickWm() } 2 { [HjW]::ClickMouse() } 3 { [HjW]::PressEnter() } }
        Log ("try {0} foreground={1}" -f $attempt, [HjW]::DlgIsFore())
        Start-Sleep -Seconds 2
      }
    } else {
      if ($present) { Log 'print dialog closed' }
      $present = $false
    }
  } catch { Log ("error: {0}" -f $_) }
  Start-Sleep -Milliseconds 400
}
