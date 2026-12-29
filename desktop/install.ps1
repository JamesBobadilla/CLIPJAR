# Builds ClipJar.exe, copies the app to your user folder and adds a desktop icon.
param([string]$Target = (Join-Path $env:USERPROFILE 'ClipJar'))
$ErrorActionPreference = 'Stop'
$source = Split-Path $PSScriptRoot -Parent
Add-Type -AssemblyName System.Drawing

# Icon: a download arrow on red, drawn at each size Windows asks for.
function New-IconPng([int]$size) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'; $g.ScaleTransform($size / 64, $size / 64)
  $fill = { param($hex) New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml($hex)) }
  $round = { param($hex, $x, $y, $w, $h, $r)
    $p = New-Object System.Drawing.Drawing2D.GraphicsPath
    $p.AddArc($x, $y, 2*$r, 2*$r, 180, 90); $p.AddArc($x+$w-2*$r, $y, 2*$r, 2*$r, 270, 90)
    $p.AddArc($x+$w-2*$r, $y+$h-2*$r, 2*$r, 2*$r, 0, 90); $p.AddArc($x, $y+$h-2*$r, 2*$r, 2*$r, 90, 90)
    $p.CloseFigure(); $g.FillPath((& $fill $hex), $p) }
  & $round '#ff0033' 3 3 58 58 15
  $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), 6.5
  $pen.StartCap = $pen.EndCap = 'Round'; $pen.LineJoin = 'Round'
  $g.DrawLine($pen, 32, 15, 32, 38)
  $g.DrawLines($pen, [System.Drawing.PointF[]]@((New-Object System.Drawing.PointF 21, 28), (New-Object System.Drawing.PointF 32, 39), (New-Object System.Drawing.PointF 43, 28)))
  $g.DrawLine($pen, 18, 49, 46, 49)
  $g.Dispose(); $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
  return ,$ms.ToArray()
}
$sizes = 16, 24, 32, 48, 64, 256
$images = @(foreach ($s in $sizes) { ,(New-IconPng $s) })
$icon = Join-Path $PSScriptRoot 'icon.ico'
$out = New-Object System.IO.BinaryWriter ([System.IO.File]::Create($icon))
$out.Write([uint16]0); $out.Write([uint16]1); $out.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $dim = [byte]($sizes[$i] % 256)
  $out.Write($dim); $out.Write($dim); $out.Write([byte]0); $out.Write([byte]0)
  $out.Write([uint16]1); $out.Write([uint16]32); $out.Write([uint32]$images[$i].Length); $out.Write([uint32]$offset)
  $offset += $images[$i].Length
}
foreach ($image in $images) { $out.Write([byte[]]$image) }
$out.Close()

$exe = Join-Path $source 'ClipJar.exe'
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /optimize "/win32icon:$icon" "/out:$exe" /reference:System.Windows.Forms.dll (Join-Path $PSScriptRoot 'Launcher.cs')
if ($LASTEXITCODE -ne 0) { throw 'The launcher did not compile.' }

New-Item -ItemType Directory -Force $Target | Out-Null
# The app may be open: its exe is locked then, and an older copy of it works just as well.
$locked = $false
foreach ($item in 'bin', 'public', 'desktop', 'lib.mjs', 'lib.test.mjs', 'store.mjs', 'server.mjs', 'README.txt', 'ClipJar.exe') {
  try { Copy-Item (Join-Path $source $item) $Target -Recurse -Force }
  catch [System.IO.IOException] { if ($item -notmatch 'bin|exe') { throw }; $locked = $true }
}

# Settings belong to whoever uses the app, so an existing file is never replaced.
if (-not (Test-Path (Join-Path $Target 'settings.json'))) { Copy-Item (Join-Path $source 'settings.json') $Target }

$link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'ClipJar.lnk'))
$link.TargetPath = Join-Path $Target 'ClipJar.exe'
$link.WorkingDirectory = $Target
$link.Description = 'Save online videos as MP4 or MP3'
$link.IconLocation = (Join-Path $Target 'desktop\icon.ico') + ',0'
$link.Save()
"Installed to $Target"
if ($locked) { 'The app is open, so its program files were left as they were. Close it and run this again to update those too.' }
