#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
label=local.reinfo.collect
domain="gui/$(id -u)"
path="$HOME/Library/LaunchAgents/$label.plist"
umask 077
mkdir -p "$HOME/Library/LaunchAgents" .local
node="$(command -v node)"
start="$("$node" --input-type=module -e 'import { dailyStart } from "./src/collection-schedule.ts"; console.log(dailyStart)')"
hour=$((10#${start%:*}))
minute=$((10#${start#*:}))
cat > .local/collect.plist <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>$label</string>
<key>WorkingDirectory</key><string>$PWD</string>
<key>ProgramArguments</key><array><string>$node</string><string>$PWD/server/schedule.ts</string></array>
<key>StartCalendarInterval</key><dict><key>Hour</key><integer>$hour</integer><key>Minute</key><integer>$minute</integer></dict>
<key>StandardOutPath</key><string>$PWD/.local/schedule.log</string>
<key>StandardErrorPath</key><string>$PWD/.local/schedule.log</string>
</dict></plist>
PLIST
plutil -lint .local/collect.plist
if test -e "$path" && ! grep -Fq "$PWD/server/schedule.ts" "$path";then echo "Unrelated job exists: $path";exit 1; fi
if launchctl print "$domain/$label" >/dev/null 2>&1;then launchctl bootout "$domain/$label";fi
cp .local/collect.plist "$path"
touch .local/collect.enabled
launchctl bootstrap "$domain" "$path"
launchctl print "$domain/$label" | grep -E 'state =|program =|Minute|Hour'
