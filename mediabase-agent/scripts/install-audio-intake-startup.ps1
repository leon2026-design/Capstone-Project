[CmdletBinding()]
param([switch]$Run, [switch]$PrepareOnly)

$ErrorActionPreference = 'Stop'
$intakeDirectory = Split-Path -Parent $PSScriptRoot
$npm = (Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue).Source
if (-not $npm) { throw 'Install Node.js 22 or later and reopen PowerShell.' }

function Test-AudioIntakeReady {
    try {
        $response = Invoke-WebRequest -Uri 'http://127.0.0.1:4318/ready' -UseBasicParsing -TimeoutSec 2
        return $response.StatusCode -eq 200 -and $response.Content.StartsWith('MOS Audio Intake is ready.')
    } catch { return $false }
}

if ($Run) {
    if (Test-AudioIntakeReady) { exit 0 }
    $logDirectory = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'MOS'
    New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
    $env:MEDIABASE_LIVE_FORM_PREVIEW = 'true'
    Set-Location -LiteralPath $intakeDirectory
    & $npm run audio:intake *> (Join-Path $logDirectory 'audio-intake.log')
    exit $LASTEXITCODE
}

Push-Location -LiteralPath $intakeDirectory
try {
    & $npm run audio:prepare
    if ($LASTEXITCODE -ne 0) { throw 'MOS Audio Intake preparation failed. See the output above.' }
} finally { Pop-Location }
if ($PrepareOnly) { return }

$startupDirectory = [Environment]::GetFolderPath('Startup')
if (-not $startupDirectory) { throw 'Windows could not locate your Startup folder.' }
$shortcutPath = Join-Path $startupDirectory 'MOS Audio Intake.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = (Get-Command powershell.exe -CommandType Application).Source
$shortcut.Arguments = '-NoProfile -WindowStyle Hidden -File "{0}" -Run' -f $PSCommandPath
$shortcut.WorkingDirectory = $intakeDirectory
$shortcut.Description = 'Start the local MOS Audio Intake when you sign in.'
if (-not (Test-AudioIntakeReady)) {
    $launcher = Start-Process -FilePath $shortcut.TargetPath -ArgumentList $shortcut.Arguments -WorkingDirectory $intakeDirectory -WindowStyle Hidden -PassThru
    $ready = $false
    for ($attempt = 0; $attempt -lt 15 -and -not $launcher.HasExited; $attempt++) {
        if (Test-AudioIntakeReady) { $ready = $true; break }
        Start-Sleep -Seconds 1
    }
    if (-not $ready) { throw 'MOS Audio Intake did not start. See %LOCALAPPDATA%\MOS\audio-intake.log.' }
}
$shortcut.Save()
Write-Output 'MOS Audio Intake was added to Windows startup. Open http://127.0.0.1:4318/ on this computer to check it.'
