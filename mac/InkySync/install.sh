#!/usr/bin/env bash
# Install the InkySync menu bar app into ~/Applications and set up the mirror.
#
#   mac/InkySync/install.sh
#
# Environment overrides:
#   INK_SERVER   server URL (default https://lepotato.taild95077.ts.net:8902)
#   INK_FOLDER   mirror folder (default ~/InkVault)
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
app="$HOME/Applications/InkySync.app"
config_dir="$HOME/.config/ink-agent"
config="$config_dir/config.json"
server="${INK_SERVER:-https://lepotato.taild95077.ts.net:8902}"
folder="${INK_FOLDER:-$HOME/InkVault}"

"$here/build.sh" "$app"

mkdir -p "$HOME/Applications" "$folder" "$config_dir"
chmod 700 "$config_dir"

if [ ! -f "$config" ]; then
  device="$(scutil --get ComputerName 2>/dev/null || hostname)"
  device="${device//\"/\\\"}"
  cat > "$config" <<EOF
{
  "server": "$server",
  "folder": "$folder",
  "device_name": "$device",
  "scan_seconds": 1,
  "poll_seconds": 5
}
EOF
  chmod 600 "$config"
  echo "wrote $config"
else
  echo "kept existing $config"
fi

# Stop a running instance first: the one-shot pass takes the agent's single-instance lock.
if pgrep -x InkySync >/dev/null 2>&1; then
  osascript -e 'tell application "InkySync" to quit' >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5 6; do
    pgrep -x InkySync >/dev/null 2>&1 || break
    sleep 0.5
  done
fi
if pgrep -x inkagent >/dev/null 2>&1; then
  pkill -x inkagent 2>/dev/null || true
  sleep 0.5
fi

# One pass before the menu bar starts so the folder is populated and any existing local notes upload.
"$app/Contents/MacOS/inkagent" -config "$config" -once

# Start at login: write the LaunchAgent (the menu bar's Start at login checkbox toggles this file).
launch_agents="$HOME/Library/LaunchAgents"
mkdir -p "$launch_agents"
cat > "$launch_agents/com.autumnsgrove.inkysync.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>com.autumnsgrove.inkysync</string>
	<key>ProgramArguments</key>
	<array>
		<string>$app/Contents/MacOS/InkySync</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<false/>
	<key>ProcessType</key>
	<string>Interactive</string>
	<key>LimitLoadToSessionType</key>
	<string>Aqua</string>
</dict>
</plist>
EOF

open -a "$app"
echo "InkySync is running in the menu bar; mirror folder: $folder"
