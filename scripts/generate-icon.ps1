# 生成 6 套应用图标变体（a–f），供设置页切换 + 打包主图标
# 设计：iOS squircle（圆角 22.5%）+ 垂直渐变 + 字形紧边界居中（主体约占 50%，留白舒展）
# 字形用 GraphicsPath.AddString 取精确轮廓，符号用几何绘制，避免字体度量带来的偏心
# 用法：
#   pwsh -File scripts/generate-icon.ps1                 # 生成全部 6 套 + 默认 icon.ico(E)
#   pwsh -File scripts/generate-icon.ps1 -Variant c      # 只生成 c，并写入 resources/icon.ico
param(
  [ValidateSet('a', 'b', 'c', 'd', 'e', 'f', 'all')]
  [string]$Variant = 'all'
)

Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = 'Stop'

$root = Split-Path $PSScriptRoot -Parent
$icoDir = Join-Path $root 'resources\icons'
$thumbDir = Join-Path $root 'src\renderer\src\assets\icon-variants'
New-Item -ItemType Directory -Force -Path $icoDir | Out-Null
New-Item -ItemType Directory -Force -Path $thumbDir | Out-Null

# 每套变体：渐变底、字色、字体、字形高度占比、右侧符号、是否加内描边
$variants = @{
  a = @{ top = @(60, 71, 99); bottom = @(26, 32, 56); fg = @(255, 255, 255); font = 'Segoe UI'; sym = 'none'; cap = 0.5; edge = $false }
  b = @{ top = @(60, 71, 99); bottom = @(26, 32, 56); fg = @(255, 255, 255); font = 'Segoe UI'; sym = 'down'; cap = 0.5; edge = $false }
  c = @{ top = @(251, 251, 253); bottom = @(232, 234, 240); fg = @(36, 38, 44); font = 'Segoe UI'; sym = 'none'; cap = 0.5; edge = $true }
  d = @{ top = @(42, 45, 51); bottom = @(42, 45, 51); fg = @(255, 255, 255); font = 'Arial Black'; sym = 'none'; cap = 0.48; edge = $false }
  e = @{ top = @(247, 244, 237); bottom = @(234, 228, 215); fg = @(43, 39, 33); font = 'Georgia'; sym = 'none'; cap = 0.5; edge = $true }
  f = @{ top = @(29, 35, 48); bottom = @(29, 35, 48); fg = @(255, 255, 255); font = 'Consolas'; sym = 'gt'; cap = 0.46; edge = $false }
}

function New-RoundedRectPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

function New-GlyphPath([string]$char, [string]$family, [float]$emSize) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $sf = [System.Drawing.StringFormat]::GenericTypographic
  $p.AddString($char, (New-Object System.Drawing.FontFamily($family)), 0, $emSize, (New-Object System.Drawing.PointF(0, 0)), $sf)
  return $p
}

function Add-DownArrow($g, [float]$x, [float]$top, [float]$bottom, [float]$size, $brush) {
  $w = $size * 0.135          # 箭头三角宽
  $sw = $size * 0.042         # 竖杆宽
  $headH = $size * 0.072
  $cx = $x + $w / 2
  # 竖杆
  $bar = New-RoundedRectPath ([float]($cx - $sw / 2)) ([float]$top) ([float]$sw) ([float]($bottom - $top - $headH * 0.55)) ([float]($sw / 2))
  $g.FillPath($brush, $bar)
  # 三角头
  $tri = New-Object System.Drawing.Drawing2D.GraphicsPath
  $tri.AddPolygon([System.Drawing.PointF[]]@(
    (New-Object System.Drawing.PointF([float]($x), [float]($bottom - $headH))),
    (New-Object System.Drawing.PointF([float]($x + $w), [float]($bottom - $headH))),
    (New-Object System.Drawing.PointF([float]$cx, [float]$bottom))
  ))
  $g.FillPath($brush, $tri)
}

function Add-Chevron($g, [float]$x, [float]$top, [float]$bottom, [float]$size, $brush) {
  $w = $size * 0.10
  $pen = New-Object System.Drawing.Pen($brush.Color, [float]($size * 0.042))
  $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
  $g.DrawLines($pen, [System.Drawing.PointF[]]@(
    (New-Object System.Drawing.PointF([float]$x, [float]$top)),
    (New-Object System.Drawing.PointF([float]($x + $w), [float](($top + $bottom) / 2))),
    (New-Object System.Drawing.PointF([float]$x, [float]$bottom))
  ))
}

function New-IconBitmap([int]$size, [string]$key) {
  $v = $variants[$key]
  $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)

  $cTop = [System.Drawing.Color]::FromArgb(255, $v.top[0], $v.top[1], $v.top[2])
  $cBottom = [System.Drawing.Color]::FromArgb(255, $v.bottom[0], $v.bottom[1], $v.bottom[2])
  $fg = [System.Drawing.Color]::FromArgb(255, $v.fg[0], $v.fg[1], $v.fg[2])

  $radius = [float]($size * 0.225)
  $bgPath = New-RoundedRectPath 0 0 $size $size $radius
  $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.PointF(0, 0)),
    (New-Object System.Drawing.PointF(0, $size)),
    $cTop, $cBottom)
  $g.FillPath($bgBrush, $bgPath)

  if ($v.edge -and $size -ge 32) {
    $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(20, 0, 0, 0), 1)
    $g.DrawPath($pen, $bgPath)
  }

  # 字形：按 cap 高度反算 em size（各字体 cap/em 比例来自字体度量）
  $capRatio = @{ 'Segoe UI' = 0.70; 'Arial Black' = 0.716; 'Georgia' = 0.692; 'Consolas' = 0.657 }
  $emSize = [float]($size * $v.cap / $capRatio[$v.font])
  if ($size -le 32 -and $v.sym -ne 'none') { $emSize = $emSize * 1.10 }

  $mPath = New-GlyphPath 'M' $v.font $emSize
  $mb = $mPath.GetBounds()

  $fBrush = New-Object System.Drawing.SolidBrush($fg)
  $smallNoSym = $size -le 32 -and $v.sym -ne 'none'   # 小尺寸只留 M，避免糊成一团

  $symW = 0.0
  if (-not $smallNoSym) {
    switch ($v.sym) {
      'down' { $symW = $size * 0.135 }
      'gt'   { $symW = $size * 0.10 }
      default { $symW = 0.0 }
    }
  }
  $gap = if ($smallNoSym -or $v.sym -eq 'none') { 0.0 } else { $size * 0.045 }
  $totalW = $mb.Width + $gap + $symW

  # 整体水平居中；字形垂直居中（用紧边界，而非字体行高）
  $x0 = ($size - $totalW) / 2
  $dx = [float]($x0 - $mb.X)
  $dy = [float](($size - $mb.Height) / 2 - $mb.Y)

  $g.TranslateTransform($dx, $dy)
  $g.FillPath($fBrush, $mPath)
  $g.ResetTransform()

  $mLeft = [float]$x0
  $mTop = [float](($size - $mb.Height) / 2)
  $mBottom = [float]($mTop + $mb.Height)
  $symX = [float]($mLeft + $mb.Width + $gap)

  if (-not $smallNoSym) {
    switch ($v.sym) {
      'down' {
        # 竖杆略高于 M 顶部，箭头尖端与 M 底部对齐
        Add-DownArrow $g $symX ([float]($mTop + $mb.Height * 0.06)) $mBottom $size $fBrush
      }
      'gt' {
        Add-Chevron $g $symX ([float]($mTop + $mb.Height * 0.16)) ([float]($mTop + $mb.Height * 0.84)) $size $fBrush
      }
    }
  }

  $g.Dispose()
  return $bmp
}

function Get-BmpEntry([System.Drawing.Bitmap]$bmp) {
  $w = $bmp.Width; $h = $bmp.Height
  $rect = New-Object System.Drawing.Rectangle(0, 0, $w, $h)
  $data = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $stride = $data.Stride
  $bytes = New-Object byte[] ($stride * $h)
  [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $bytes, 0, $bytes.Length)
  $bmp.UnlockBits($data)

  $maskStride = [int]([Math]::Ceiling($w / 32.0) * 4)
  $ms = New-Object System.IO.MemoryStream
  $bw = New-Object System.IO.BinaryWriter($ms)
  $bw.Write([int]40); $bw.Write([int]$w); $bw.Write([int]($h * 2))
  $bw.Write([short]1); $bw.Write([short]32); $bw.Write([int]0)
  $bw.Write([int]($w * $h * 4 + $maskStride * $h)); $bw.Write([int]0); $bw.Write([int]0); $bw.Write([int]0); $bw.Write([int]0)
  for ($y = $h - 1; $y -ge 0; $y--) {
    for ($x = 0; $x -lt $w; $x++) {
      $i = $y * $stride + $x * 4
      $bw.Write($bytes[$i]); $bw.Write($bytes[$i + 1]); $bw.Write($bytes[$i + 2]); $bw.Write($bytes[$i + 3])
    }
  }
  $bw.Write((New-Object byte[] ($maskStride * $h)))
  $bw.Flush()
  return $ms.ToArray()
}

function Write-Ico([string]$outPath, [string]$key) {
  $sizes = @(16, 24, 32, 48, 64, 128, 256)
  $entries = New-Object System.Collections.Generic.List[object]
  foreach ($size in $sizes) {
    $bmp = New-IconBitmap $size $key
    $payload = [byte[]](Get-BmpEntry $bmp)
    $entries.Add([pscustomobject]@{ Size = $size; Data = $payload })
    $bmp.Dispose()
  }
  $fs = [System.IO.File]::Create($outPath)
  $bw = New-Object System.IO.BinaryWriter($fs)
  $bw.Write([short]0); $bw.Write([short]1); $bw.Write([short]$entries.Count)
  $offset = 6 + 16 * $entries.Count
  foreach ($e in $entries) {
    $dim = if ($e.Size -ge 256) { 0 } else { $e.Size }
    $bw.Write([byte]$dim); $bw.Write([byte]$dim); $bw.Write([byte]0); $bw.Write([byte]0)
    $bw.Write([short]1); $bw.Write([short]32)
    $bw.Write([int]$e.Data.Length); $bw.Write([int]$offset)
    $offset += $e.Data.Length
  }
  foreach ($e in $entries) { $bw.Write([byte[]]$e.Data) }
  $bw.Flush(); $bw.Close(); $fs.Close()
  Write-Output "ico  $key -> $outPath ($((Get-Item $outPath).Length) bytes)"
}

function Write-Thumb([string]$key) {
  $bmp = New-IconBitmap 128 $key
  $out = Join-Path $thumbDir "$key.png"
  $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  Write-Output "png  $key -> $out"
}

$keys = if ($Variant -eq 'all') { @('a', 'b', 'c', 'd', 'e', 'f') } else { @($Variant) }
foreach ($k in $keys) {
  Write-Ico (Join-Path $icoDir "$k.ico") $k
  Write-Thumb $k
}

$mainKey = if ($Variant -eq 'all') { 'e' } else { $Variant }
Write-Ico (Join-Path $root 'resources\icon.ico') $mainKey
Write-Output "done: 6 variants ready, main icon = $mainKey"