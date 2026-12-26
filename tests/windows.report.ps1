# Printed when the Windows check fails: what is running and what is on the screen.
Get-Process | Where-Object { $_.ProcessName -match 'Chess|webview' } | Format-Table Id, ProcessName, MainWindowTitle, Responding
Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Select-Object -First 1 -ExpandProperty CommandLine
Get-ChildItem 'C:\Program Files (x86)\Microsoft\EdgeWebView\Application' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name
Get-ChildItem "$env:LOCALAPPDATA\io.github.sankilsudrik.chesspredictor" -Recurse -Depth 1 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName
netstat -ano | Select-String ':9222'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$area = [System.Windows.Forms.SystemInformation]::VirtualScreen
$full = New-Object System.Drawing.Bitmap $area.Width, $area.Height
[System.Drawing.Graphics]::FromImage($full).CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size)
$small = New-Object System.Drawing.Bitmap $full, 800, ([int](800 * $area.Height / $area.Width))
$memory = New-Object System.IO.MemoryStream
$small.Save($memory, [System.Drawing.Imaging.ImageFormat]::Jpeg)
'SCREEN ' + [Convert]::ToBase64String($memory.ToArray())
