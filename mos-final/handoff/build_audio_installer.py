from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import base64,io,json
root=Path(__file__).resolve().parents[2]
source=root/'mediabase-agent'
files=[source/f for f in ['package.json','package-lock.json','tsconfig.json','scripts/local-environment.cjs','scripts/checkAudioIntake.ts','scripts/audioIntake.ts','scripts/audioIntakeFile.ts','scripts/audioFormFile.ts','scripts/sampleRoundtrip.ts','fixtures/mock-mediabase.html','scripts/prepareAudioIntake.cjs']]
for directory in ['web','src']:
    files.extend(p for p in (source/directory).rglob('*') if p.is_file() and p.suffix in ['.ts','.js','.html','.css','.json','.svg'])
launchers={'mac':"""#!/bin/sh
set -eu
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$(dirname "$0")"
[ -f payload/package.json ] || { echo 'Extract the entire ZIP before running the installer.' >&2; exit 1; }
dest="$HOME/Library/Application Support/MOS/Audio Intake"
mkdir -p "$dest"
cp -R payload/. "$dest/"
cd "$dest"
exec sh scripts/install-audio-intake-startup.sh
""",'win':r"""@echo off
setlocal
set "dest=%LOCALAPPDATA%\MOS\Audio Intake"
if not exist "%~dp0payload\package.json" (
    echo Extract the entire ZIP before running Install Audio Intake.cmd.
    pause
    exit /b 1
)
robocopy "%~dp0payload" "%dest%" /E /NFL /NDL /NJH /NJS
if errorlevel 8 goto failed
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%dest%\scripts\install-audio-intake-startup.ps1"
if not errorlevel 1 exit /b 0
:failed
echo Installation did not finish. Check the messages above.
pause
exit /b 1
"""}
packages={}
for target,launcher in launchers.items():
    stream=io.BytesIO()
    with ZipFile(stream,'w',ZIP_DEFLATED) as archive:
        ext='sh' if target=='mac' else 'ps1'
        for p in files+[source/('scripts/install-audio-intake-startup.'+ext)]:
            archive.write(p,'payload/'+p.relative_to(source).as_posix())
        name='Install Audio Intake.'+('command' if target=='mac' else 'cmd')
        entry=ZipInfo(name);entry.create_system=3;entry.external_attr=0o100755<<16
        archive.writestr(entry,launcher if target=='mac' else launcher.replace('\n','\r\n'))
    with ZipFile(stream) as archive:
        assert archive.testzip() is None and 'payload/web/audio-intake/form-flow.js' in archive.namelist()
    packages[target]=base64.b64encode(stream.getvalue()).decode()
(root/'mos-final/AudioInstaller.js').write_text('function finalAudioInstaller(platform) {\n  finalAdmin_();\n  if(platform !== "mac" && platform !== "win") throw Error("Select an installer platform.");\n  return '+json.dumps(packages)+'[platform];\n}\n')
