$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RootDir = Split-Path -Parent $ScriptDir
$AssetsDir = Join-Path $RootDir 'assets'
New-Item -ItemType Directory -Path $AssetsDir -Force | Out-Null

function New-AppBitmap([int]$Size) {
  $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.Clear([System.Drawing.Color]::Transparent)

  $margin = [float]($Size * 0.03)
  $w = [float]($Size - $margin * 2)
  $radius = [float]($Size * 0.22)
  $d = $radius * 2

  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddArc($margin, $margin, $d, $d, 180, 90)
  $path.AddArc($margin + $w - $d, $margin, $d, $d, 270, 90)
  $path.AddArc($margin + $w - $d, $margin + $w - $d, $d, $d, 0, 90)
  $path.AddArc($margin, $margin + $w - $d, $d, $d, 90, 90)
  $path.CloseFigure()

  $bgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 0, 103, 192))
  $g.FillPath($bgBrush, $path)

  $tileBrushFull = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 255, 255, 255))
  $tileBrushSoft = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(182, 255, 255, 255))
  $tileBrushMid = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(232, 255, 255, 255))

  function Fill-RoundedRect($graphics, $brush, [float]$x, [float]$y, [float]$rw, [float]$rh, [float]$rr) {
    $rp = New-Object System.Drawing.Drawing2D.GraphicsPath
    $rd = $rr * 2
    $rp.AddArc($x, $y, $rd, $rd, 180, 90)
    $rp.AddArc($x + $rw - $rd, $y, $rd, $rd, 270, 90)
    $rp.AddArc($x + $rw - $rd, $y + $rh - $rd, $rd, $rd, 0, 90)
    $rp.AddArc($x, $y + $rh - $rd, $rd, $rd, 90, 90)
    $rp.CloseFigure()
    $graphics.FillPath($brush, $rp)
    $rp.Dispose()
  }

  $pad = [float]($Size * 0.21)
  $gap = [float]($Size * 0.08)
  $tile = [float](($Size - $pad * 2 - $gap) / 2)
  $tr = [float]($Size * 0.065)

  Fill-RoundedRect $g $tileBrushFull $pad $pad $tile $tile $tr
  Fill-RoundedRect $g $tileBrushSoft ($pad + $tile + $gap) $pad $tile $tile $tr
  Fill-RoundedRect $g $tileBrushSoft $pad ($pad + $tile + $gap) $tile $tile $tr
  Fill-RoundedRect $g $tileBrushMid ($pad + $tile + $gap) ($pad + $tile + $gap) $tile $tile $tr

  $g.Dispose()
  return $bmp
}

# Save 256x256 and 512x512 PNG
$png256 = New-AppBitmap 256
$png256Path = Join-Path $AssetsDir 'icon.png'
$png256.Save($png256Path, [System.Drawing.Imaging.ImageFormat]::Png)
$png256.Dispose()

$png512 = New-AppBitmap 512
$png512Path = Join-Path $AssetsDir 'icon-512.png'
$png512.Save($png512Path, [System.Drawing.Imaging.ImageFormat]::Png)
$png512.Dispose()

# Build multi-size PNG-in-ICO file (16, 32, 48, 256)
$sizes = @(16, 32, 48, 256)
$frames = @()
foreach ($s in $sizes) {
  $b = New-AppBitmap $s
  $ms = New-Object System.IO.MemoryStream
  $b.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $frames += ,($ms.ToArray())
  $ms.Dispose()
  $b.Dispose()
}

$icoPath = Join-Path $AssetsDir 'icon.ico'
$fs = [System.IO.File]::Open($icoPath, [System.IO.FileMode]::Create)
$bw = New-Object System.IO.BinaryWriter($fs)
# ICONDIR header
$bw.Write([uint16]0) # reserved
$bw.Write([uint16]1) # type: icon
$bw.Write([uint16]$sizes.Count)

$offset = 6 + (16 * $sizes.Count)
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $s = $sizes[$i]
  $bytes = $frames[$i]
  $dim = 0
  if ($s -lt 256) { $dim = $s }
  $bw.Write([byte]$dim)
  $bw.Write([byte]$dim)
  $bw.Write([byte]0) # color count
  $bw.Write([byte]0) # reserved
  $bw.Write([uint16]1) # planes
  $bw.Write([uint16]32) # bit count
  $bw.Write([uint32]$bytes.Length)
  $bw.Write([uint32]$offset)
  $offset += $bytes.Length
}
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $bw.Write($frames[$i])
}
$bw.Close()
$fs.Close()

Write-Output "Generated: $png256Path, $png512Path, $icoPath"
