param([long]$Frame, [long]$Tab, [switch]$ConfirmSelection)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

# IShellBrowser inherits IOleWindow. Its first method identifies the tab HWND
# for a given ShellWindows entry even when several tabs share one frame.
if ($Tab -or !$Frame) {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ExplorerTab {
    [ComImport, Guid("6D5140C1-7436-11CE-8034-00AA006009FA"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Services {
        [PreserveSig] int QueryService(ref Guid service, ref Guid iid, out Browser browser);
    }
    [ComImport, Guid("000214E2-0000-0000-C000-000000000046"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Browser {
        [PreserveSig] int GetWindow(out IntPtr handle);
    }
    public static long Handle(object window) {
        Guid service = typeof(Browser).GUID, iid = service;
        Browser browser;
        IntPtr handle;
        if (((Services)window).QueryService(ref service, ref iid, out browser) != 0 ||
            browser == null || browser.GetWindow(out handle) != 0) return 0;
        return handle.ToInt64();
    }
}
"@
}
if (!$Frame) { return }

$shell = New-Object -ComObject Shell.Application
function Get-SelectedFile {
    $active = $null
    foreach ($entry in $shell.Windows()) {
        if ([long]$entry.HWND -ne $Frame) { continue }
        if ($entry.FullName -ne [IO.Path]::Combine($env:windir, 'explorer.exe')) { continue }
        if ($Tab -and [ExplorerTab]::Handle($entry) -ne $Tab) { continue }
        if ($active) { return }
        $active = $entry
    }
    if (!$active) { return }
    $items = $active.Document.SelectedItems()
    if ($items.Count -ne 1) { return }
    $item = $items.Item(0)
    if (!$item.IsFileSystem -or $item.IsFolder -or $item.IsLink) { return }
    $file = [string]$item.Path
    if ($file -notmatch '^[A-Za-z]:\\[^:/]+$') { return }
    $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($file))
    if ($drive.DriveType -notin 'Fixed', 'Removable') { return }
    # Leave shortcuts, directory junctions and online-only placeholders alone.
    $node = [IO.FileInfo]::new($file)
    if (!$node.Exists) { return }
    while ($node) {
        if ($node.Attributes -band ([IO.FileAttributes]::ReparsePoint -bor [IO.FileAttributes]::Offline)) { return }
        if ($node -is [IO.FileInfo]) { $node = $node.Directory } else { $node = $node.Parent }
    }
    return $file
}
function Write-Selection([string]$File) {
    [Console]::WriteLine((@{ frame = $Frame; tab = $Tab; file = $File } | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
}
$first = Get-SelectedFile
if (!$first) { return }
Write-Selection $first
if ($ConfirmSelection -and [Console]::ReadLine() -ceq 'confirm') {
    $latest = Get-SelectedFile
    if ($latest) { Write-Selection $latest }
}
