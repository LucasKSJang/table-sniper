# Keeps Windows from idle-sleeping while table-sniper runs, and a click into the bot's window from stopping it. Exits when the
# parent node process exits.
# ASCII only: Windows PowerShell 5.1 reads a script without a BOM in the system code page.
param([int]$ParentPid)
$sig = @'
[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);
[DllImport("kernel32.dll")] public static extern bool FreeConsole();
[DllImport("kernel32.dll")] public static extern bool AttachConsole(int pid);
[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
[DllImport("kernel32.dll")] public static extern bool GetConsoleMode(IntPtr input, out uint mode);
[DllImport("kernel32.dll")] public static extern bool SetConsoleMode(IntPtr input, uint mode);
[DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
'@
$power = Add-Type -MemberDefinition $sig -Name 'Power' -Namespace 'TableSniper' -PassThru
# ES_CONTINUOUS (0x80000000) | ES_SYSTEM_REQUIRED (0x00000001)
[void]$power::SetThreadExecutionState([uint32]2147483649)
# In the console window of Windows 10 a click selects text, and a program that writes there then waits until someone presses a
# key: one stray click, and the bot stood still without a word. So its window takes no clicks while it runs. This script has a
# console of its own, hidden, and is attached to the window of the bot only for this moment.
[void]$power::FreeConsole()
if ($power::AttachConsole($ParentPid)) {
  $console = $power::CreateFileW('CONIN$', [uint32]3221225472, 3, [IntPtr]::Zero, 3, 0, [IntPtr]::Zero)
  $mode = [uint32]0
  if ($power::GetConsoleMode($console, [ref]$mode)) {
    # Without ENABLE_QUICK_EDIT_MODE (0x40) and ENABLE_MOUSE_INPUT (0x10), which would hand the clicks to the bot instead. What
    # is changed counts only with ENABLE_EXTENDED_FLAGS (0x80).
    [void]$power::SetConsoleMode($console, [uint32](($mode -band 0xFFAF) -bor 0x80))
  }
  [void]$power::CloseHandle($console)
  [void]$power::FreeConsole()
}
while ($true) {
  if ($ParentPid -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { exit 0 }
  Start-Sleep -Seconds 30
}
