#!/bin/sh
set -eu

case "${1-}" in
    ''|--prepare-only) ;;
    *) echo 'Usage: sh scripts/install-audio-intake-startup.sh [--prepare-only]' >&2; exit 2 ;;
esac
[ "$#" -le 1 ] || exit 2
[ "$(uname -s)" = Darwin ] || { echo 'This installer runs on macOS.' >&2; exit 1; }
command -v npm >/dev/null || { echo 'Install Node.js 22 or later and reopen Terminal.' >&2; exit 1; }

cd -P "$(dirname "$0")/.."
npm run audio:prepare
if [ "${1-}" = --prepare-only ]; then exit 0; fi

node_path=$(node -p 'process.execPath')
label=org.musicoperationssuite.audio-intake
domain="gui/$(id -u)"
agent_dir="$HOME/Library/LaunchAgents"
log_dir="$HOME/Library/Logs/MOS"
plist="$agent_dir/$label.plist"
mkdir -p "$agent_dir" "$log_dir"

escape_xml() { printf '%s' "$1" | sed 's/&/\&amp;/g; s/</\&lt;/g; s/>/\&gt;/g'; }
staged=$(mktemp "$agent_dir/.mos-audio-intake.XXXXXX")
trap 'rm -f "$staged"' EXIT
cat > "$staged" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array>
    <string>$(escape_xml "$node_path")</string>
    <string>--import</string><string>tsx</string><string>scripts/audioIntake.ts</string>
  </array>
  <key>WorkingDirectory</key><string>$(escape_xml "$PWD")</string>
  <key>EnvironmentVariables</key><dict>
    <key>MEDIABASE_LIVE_FORM_PREVIEW</key><string>true</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$(escape_xml "$log_dir/audio-intake.log")</string>
  <key>StandardErrorPath</key><string>$(escape_xml "$log_dir/audio-intake.log")</string>
</dict>
</plist>
EOF
plutil -lint "$staged"
mv -f "$staged" "$plist"

if ! launchctl print "$domain/$label" >/dev/null 2>&1; then
    launchctl bootstrap "$domain" "$plist"
fi

for attempt in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    if curl -fsS --max-time 1 http://127.0.0.1:4318/ready | grep -q '^MOS Audio Intake is ready\.'; then
        echo 'MOS Audio Intake is ready and will start when you sign in.'
        exit 0
    fi
    sleep 1
done
echo "MOS Audio Intake did not start. Check $log_dir/audio-intake.log." >&2
exit 1
