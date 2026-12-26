# Uses the real app on Windows through the accessibility tools, like a screen reader:
#   pwsh tests/windows.check.ps1 ChessPredictor.exe
param([Parameter(Mandatory)][string]$Exe)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
$ui = [System.Windows.Automation.AutomationElement]
$all = [System.Windows.Automation.Condition]::TrueCondition
$inside = [System.Windows.Automation.TreeScope]::Descendants

function Open-App {
    $script:app = Start-Process (Resolve-Path $Exe) -PassThru
    foreach ($i in 1..60) { $app.Refresh(); if ($app.MainWindowHandle -ne 0) { return }; Start-Sleep -Milliseconds 500 }
    throw 'the app window did not open'
}
function Find([string]$Name) {
    foreach ($i in 1..60) {
        try {
            foreach ($e in $ui::FromHandle($app.MainWindowHandle).FindAll($inside, $all)) { if ($e.Current.Name -like $Name) { return $e } }
        } catch { } # the page changed while it was being read
        Start-Sleep -Milliseconds 500
    }
    throw "not on the screen: $Name"
}
function Press([string]$Name) {
    (Find $Name).GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    Start-Sleep -Milliseconds 300
}
function Show-Screen { # a small picture as text, so it can be read from the log
    $area = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $full = New-Object System.Drawing.Bitmap $area.Width, $area.Height
    [System.Drawing.Graphics]::FromImage($full).CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size)
    $small = New-Object System.Drawing.Bitmap $full, 800, ([int](800 * $area.Height / $area.Width))
    $memory = New-Object System.IO.MemoryStream
    $small.Save($memory, [System.Drawing.Imaging.ImageFormat]::Jpeg)
    'SCREEN ' + [Convert]::ToBase64String($memory.ToArray())
}

try {
    Open-App
    $null = Find '*active: EloSight*'
    foreach ($move in 'e2 e4', 'e7 e5', 'g1 f3', 'b8 c6', 'f1 b5', 'a7 a6', 'b5 a4', 'g8 f6') {
        $from, $to = $move.Split(' ')
        Press "$from, *"
        Press "$to, *"
    }
    (Find 'play d3*').Current.Name

    Press 'save game'
    $folder = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Chess Predictor'
    foreach ($i in 1..20) { if (Test-Path "$folder/*.json") { break }; Start-Sleep -Milliseconds 500 }
    $pgn = Get-Content "$folder/*.pgn" -Raw
    if ($pgn -notmatch '1\. e4 e5 2\. Nf3 Nc6 3\. Bb5 a6 4\. Ba4 Nf6') { throw "wrong saved game: $pgn" }
    if ((Get-Content "$folder/*.json" -Raw | ConvertFrom-Json).moves.Count -ne 8) { throw 'wrong saved game (json)' }
    "saved in $folder"

    # Closed and opened again: the game is still there.
    $null = $app.CloseMainWindow(); $null = $app.WaitForExit(10000)
    Open-App
    $null = Find 'play d3*'
    'windows app: ok'
} finally {
    Show-Screen
    if (!$app.HasExited) { $app.Kill() }
}
