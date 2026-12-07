[CmdletBinding()]
param([switch]$Run)

$ErrorActionPreference = 'Stop'
$intakeDirectory = Split-Path -Parent $PSScriptRoot
$npm = (Get-Command npm.cmd -CommandType Application).Source
if (-not (Test-Path -LiteralPath (Join-Path $intakeDirectory 'node_modules\tsx\package.json'))) {
    throw "Install dependencies with npm ci in $intakeDirectory first."
}

if ($Run) {
    $logDirectory = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'MOS'
    New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
    $env:MEDIABASE_LIVE_FORM_PREVIEW = 'true'
    Set-Location -LiteralPath $intakeDirectory
    & $npm run audio:intake *> (Join-Path $logDirectory 'audio-intake.log')
    exit $LASTEXITCODE
}

$startupDirectory = [Environment]::GetFolderPath('Startup')
if (-not $startupDirectory) { throw 'Windows could not locate your Startup folder.' }
$shortcutPath = Join-Path $startupDirectory 'MOS Audio Intake.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = (Get-Command powershell.exe -CommandType Application).Source
$shortcut.Arguments = '-NoProfile -WindowStyle Hidden -File "{0}" -Run' -f $PSCommandPath
$shortcut.WorkingDirectory = $intakeDirectory
$shortcut.Description = 'Start the local MOS Audio Intake when you sign in.'
$shortcut.Save()
Start-Process -FilePath $shortcut.TargetPath -ArgumentList $shortcut.Arguments -WorkingDirectory $intakeDirectory -WindowStyle Hidden
Write-Output 'MOS Audio Intake was added to Windows startup. Open http://127.0.0.1:4318/ on this computer to check it.'
