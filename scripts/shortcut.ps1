# Makes the Table Sniper shortcut for the Start menu (scripts/app.mjs calls this). It opens start.bat of the bot's folder in a window of
# its own. The usual way to make a shortcut from a script (WScript.Shell) turns the letters that the computer's language does not have
# into question marks, and a folder can be named after a person. So this asks Windows itself, which takes every letter.
param([string]$Shortcut, [string]$Folder, [string]$Icon)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

[ComImport, Guid("00021401-0000-0000-C000-000000000046")]
class ShellLink { }

[ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]
interface IShellLinkW {
  void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int size, IntPtr data, uint flags);
  void GetIDList(out IntPtr list);
  void SetIDList(IntPtr list);
  void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int size);
  void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string text);
  void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int size);
  void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string folder);
  void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int size);
  void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string text);
  void GetHotkey(out short key);
  void SetHotkey(short key);
  void GetShowCmd(out int how);
  void SetShowCmd(int how);
  void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int size, out int index);
  void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string file, int index);
  void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string file, uint reserved);
  void Resolve(IntPtr window, uint flags);
  void SetPath([MarshalAs(UnmanagedType.LPWStr)] string file);
}

public static class TableSniperShortcut {
  public static void Save(string shortcut, string program, string arguments, string folder, string icon, string about) {
    IShellLinkW link = (IShellLinkW)new ShellLink();
    link.SetPath(program);
    link.SetArguments(arguments);
    link.SetWorkingDirectory(folder);
    link.SetIconLocation(icon, 0);
    link.SetDescription(about);
    ((IPersistFile)link).Save(shortcut, true);
  }
}
'@
# start.bat is found by the folder that the shortcut starts in, so no name of a folder can break this line.
$moved = 'Table Sniper can''t find its folder. If you moved it, open Command Prompt, go to the folder in its new place and type: npm run app'
$arguments = "/c if exist start.bat (.\start.bat --open) else (echo $moved& pause)"
[TableSniperShortcut]::Save($Shortcut, $env:ComSpec, $arguments, $Folder, $Icon, 'Watches for restaurant tables and sends you the booking link.')
