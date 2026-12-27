param(
  [string]$TargetHwnd = '',
  [string]$WindowTitle = ''
)
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'SilentlyContinue'

$hwndNum = 0L
if (-not [int64]::TryParse($TargetHwnd, [ref]$hwndNum)) {
  exit 0
}

$titleHead = ''
if ($WindowTitle) {
  $titleHead = ($WindowTitle -replace '\s*-\s*(文件资源管理器|File Explorer)\s*$', '').Trim()
}

$shell = New-Object -ComObject Shell.Application
$candidates = @()
foreach ($w in $shell.Windows()) {
  try {
    if ([int64]$w.HWND -eq $hwndNum) {
      $p = $w.Document.Folder.Self.Path
      if ($p -and (Test-Path -LiteralPath $p -PathType Container)) {
        $candidates += $p
      }
    }
  } catch {
  }
}

if ($candidates.Count -eq 0) {
  exit 0
}

if ($titleHead) {
  foreach ($p in $candidates) {
    $leaf = Split-Path -Leaf $p
    if ($leaf -and $leaf -eq $titleHead) {
      Write-Output $p
      exit 0
    }
  }
}

Write-Output $candidates[0]
