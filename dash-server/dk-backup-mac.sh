#!/usr/bin/env bash
# dk-backup-mac.sh: Kineto's Mac keeps its own copy of the Pi's accounts, scores and party
# data, taken every night (about 04:00, or when the Mac wakes up after that), so losing
# the Pi (and the old Pi's copies) can't wipe every account. It keeps the last 30 nights
# in ~/DK-Backups. The key it uses can only take a copy (dk-backup allow mac on the Pi).
#   ./dk-backup-mac.sh setup     once: its key, the nightly job (then run the line it shows
#                                on the Pi: dk-backup allow mac "...")
#   ./dk-backup-mac.sh now       take a copy now
#   ./dk-backup-mac.sh           the copies it has, and how the last nights went
#   ./dk-backup-mac.sh off       stop the nightly job (the copies stay)
# Putting a copy back on the Pi: copy the file to the old Pi's /var/backups/dk/ and run
# dk-backup restore NIGHT there (see dk-backup), or ask Claude.
set -u
HERE="$HOME/DK-Backups"
STORE="$HERE/copies"
KEY="$HOME/.ssh/dk_backup_ed25519"
HOST="dk-ssh.digitsandkineto.com"   # (through the Cloudflare tunnel, from anywhere)
PROXY="/opt/homebrew/bin/cloudflared"
KEEP=30
LABEL="com.digitsandkineto.dk-backup"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOGF="$HERE/backup.log"
log() { echo "$(date '+%F %T') $*" >> "$LOGF"; }

run() {
  mkdir -p "$STORE"; chmod 700 "$HERE" "$STORE"
  local night tmp size
  night="$(date +%F)"
  tmp="$STORE/.dk-$night.tmp"
  if ssh -i "$KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=30 \
      -o ProxyCommand="$PROXY access ssh --hostname %h" "dk@$HOST" pull > "$tmp" 2>> "$LOGF" &&
      tar -tzf "$tmp" > /dev/null 2>&1; then
    mv -f "$tmp" "$STORE/dk-$night.tar.gz"
    chmod 600 "$STORE/dk-$night.tar.gz"
    size="$(stat -f %z "$STORE/dk-$night.tar.gz")"
    log "ok $STORE/dk-$night.tar.gz ($size bytes)"
    # (the newest KEEP nights stay)
    ls -1 "$STORE"/dk-*.tar.gz | sort -r | tail -n +$((KEEP + 1)) | while read -r old; do rm -f "$old"; done
    echo "Copy taken: $STORE/dk-$night.tar.gz ($size bytes)"
  else
    rm -f "$tmp"
    log "FAILED (see above)"
    echo "The copy failed: see $LOGF" >&2
    return 1
  fi
}

setup() {
  mkdir -p "$HERE" "$HOME/Library/LaunchAgents"; chmod 700 "$HERE"
  [ -f "$KEY" ] || ssh-keygen -q -t ed25519 -N "" -C "dk-backup copy for mac" -f "$KEY"
  install -m 755 "$0" "$HERE/dk-backup-mac.sh"
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$HERE/dk-backup-mac.sh</string><string>run</string></array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>4</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key><string>$HERE/launchd.log</string>
  <key>StandardErrorPath</key><string>$HERE/launchd.log</string>
</dict>
</plist>
EOF
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  echo "Nightly copies at 04:00 into $STORE. On the Pi, run once:"
  echo "  dk-backup allow mac \"$(cut -d' ' -f1,2 "$KEY.pub")\""
}

status() {
  echo "Copies in $STORE (the last $KEEP nights):"
  ls -1 "$STORE"/dk-*.tar.gz 2>/dev/null | sort -r | while read -r f; do echo "  $(basename "$f")  $(du -h "$f" | cut -f1)"; done
  echo "Last nights:"
  grep -E " (ok|FAILED)" "$LOGF" 2>/dev/null | tail -5 | sed 's/^/  /'
}

case "${1:-}" in
  run|now) run ;;
  setup) setup ;;
  off) launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null; rm -f "$PLIST"; echo "No more nightly copies (the ones in $STORE stay)." ;;
  ""|status) status ;;
  *) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//' ;;
esac
