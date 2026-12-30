#!/usr/bin/env bash
# dk-standby-setup.sh main HOSTNAME | spare USER@MAINPI HOSTNAME   (run as root; dk-standby beside it)
# Do the main Pi first, then the spare, then give the spare's key to the main Pi:
#   dk-standby-setup.sh allow USERNAME "ssh-ed25519 AAAA..."        (on the main Pi)
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
unit() { cat > "/etc/systemd/system/$1"; }
put() { tr -d '\r' < "$here/dk-standby" > /usr/local/sbin/dk-standby && chmod 755 /usr/local/sbin/dk-standby; mkdir -p /var/lib/dk-standby; }
timer() { # NAME COMMAND
  printf '[Unit]\nDescription=dk-standby %s\n\n[Service]\nType=oneshot\nExecStart=/usr/local/sbin/dk-standby %s\n' "$2" "$2" | unit "$1.service"
  printf '[Unit]\nDescription=every minute\n\n[Timer]\nOnBootSec=45s\nOnUnitInactiveSec=60s\nAccuracySec=5s\n\n[Install]\nWantedBy=timers.target\n' | unit "$1.timer"
}
case "${1:-}" in
  main)
    put; echo "HOST=$2" > /etc/dk-standby.conf
    : > /etc/dk-standby.rsyncd
    for m in "app /opt/dash-party yes" "etc /etc/dash-party yes" "party /var/lib/dash-party yes" "data /var/lib/dk-scores yes" "party-back /var/lib/dash-party no" "data-back /var/lib/dk-scores no"; do
      read -r name path ro <<< "$m"
      printf '[%s]\n  path = %s\n  read only = %s\n  uid = 0\n  gid = 0\n  use chroot = yes\n' "$name" "$path" "$ro" >> /etc/dk-standby.rsyncd
      [ "$name" = app ] && printf '  exclude = /repo\n' >> /etc/dk-standby.rsyncd
    done
    for s in dk-scores dash-party dash-tunnel; do
      mkdir -p "/etc/systemd/system/$s.service.d"
      printf '[Unit]\nConditionPathExists=!/var/lib/dk-standby/hold\n' > "/etc/systemd/system/$s.service.d/standby.conf"
    done
    printf '[Unit]\nDescription=Wait before serving: the spare may be serving\nBefore=dk-scores.service dash-party.service dash-tunnel.service\n\n[Service]\nType=oneshot\nExecStart=/usr/local/sbin/dk-standby boot\n\n[Install]\nWantedBy=multi-user.target\n' | unit dk-standby-boot.service
    timer dk-standby-guard guard
    systemctl daemon-reload
    echo "main Pi ready (not guarding yet)" ;;
  allow)
    f="$(getent passwd "$2" | cut -d: -f6)/.ssh/authorized_keys"
    sed -i '/ dk-standby spare$/d' "$f"
    printf 'restrict,from="10.0.0.0/8,172.16.0.0/12,192.168.0.0/16",command="sudo -n --preserve-env=SSH_ORIGINAL_COMMAND /usr/local/sbin/dk-standby serve" %s dk-standby spare\n' "$(echo "$3" | awk '{print $1" "$2}')" >> "$f"
    echo "the spare can copy now" ;;
  spare)
    put; printf 'PRIMARY=%s\nHOST=%s\n' "$2" "$3" > /etc/dk-standby.conf
    install -d -m 700 /root/.ssh
    [ -f /root/.ssh/dk-standby_ed25519 ] || ssh-keygen -q -t ed25519 -N '' -C dk-standby -f /root/.ssh/dk-standby_ed25519
    ssh-keyscan -t ed25519 "${2#*@}" >> /root/.ssh/known_hosts 2>/dev/null
    # (when memory runs short, the server stays and the desktop goes first)
    for s in dk-scores dash-party dash-tunnel; do
      mkdir -p "/etc/systemd/system/$s.service.d"
      printf '[Service]\nOOMScoreAdjust=-500\n' > "/etc/systemd/system/$s.service.d/standby.conf"
      systemctl disable --now "$s" >/dev/null 2>&1 || true
    done
    timer dk-standby tick
    systemctl daemon-reload
    cat /root/.ssh/dk-standby_ed25519.pub ;;
  *) echo "use: main HOSTNAME | allow USER KEY | spare USER@MAINPI HOSTNAME" >&2; exit 1 ;;
esac
