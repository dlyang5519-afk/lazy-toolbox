param(
  [Parameter(Mandatory = $true)][string]$TargetExe,
  [Parameter(Mandatory = $true)][string]$WorkingDir,
  [Parameter(Mandatory = $true)][string]$IconLocation,
  [Parameter(Mandatory = $true)][string]$Description,
  [Parameter(Mandatory = $true)][string]$WorkspaceRoot
)

$ErrorActionPreference = 'Stop'

$shell = New-Object -ComObject WScript.Shell
$desktop = [Environment]::GetFolderPath('Desktop')
$targets = @(
  (Join-Path $desktop '懒人工具箱.lnk'),
  (Join-Path $WorkspaceRoot '懒人工具箱.lnk')
)

foreach ($lnkPath in $targets) {
  $shortcut = $shell.CreateShortcut($lnkPath)
  $shortcut.TargetPath = $TargetExe
  $shortcut.WorkingDirectory = $WorkingDir
  $shortcut.IconLocation = $IconLocation
  $shortcut.Description = $Description
  $shortcut.Save()
  Write-Output $lnkPath
}

try {
  Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class ShellIconRefresh { [DllImport("shell32.dll")] public static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2); }' -ErrorAction SilentlyContinue
  [ShellIconRefresh]::SHChangeNotify(0x08000000, 0x0000, [IntPtr]::Zero, [IntPtr]::Zero)
} catch {}
