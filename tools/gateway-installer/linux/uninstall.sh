#!/bin/sh
# Removes the LogiPulse gateway service and program.
#
#   sudo sh uninstall.sh            keeps /var/lib/logipulse-gateway (pairing, PLC passwords, buffer)
#   sudo sh uninstall.sh --purge    also deletes that data and the system user
set -eu

NAME=logipulse-gateway
PURGE=no
[ "${1:-}" = --purge ] && PURGE=yes
[ "$(id -u)" = 0 ] || { echo "uninstall.sh: run as root" >&2; exit 1; }

if command -v systemctl >/dev/null 2>&1; then
  systemctl disable --now $NAME >/dev/null 2>&1 || true
  rm -f /etc/systemd/system/$NAME.service
  systemctl daemon-reload || true
fi
rm -rf /opt/$NAME /opt/$NAME.new /opt/$NAME.old

if [ $PURGE = yes ]; then
  rm -rf /var/lib/$NAME /var/lib/private/$NAME
  if id -u $NAME >/dev/null 2>&1; then
    userdel $NAME 2>/dev/null || deluser $NAME 2>/dev/null || true
  fi
  echo "LogiPulse gateway removed, with its data."
else
  echo "LogiPulse gateway removed. Its data stays in /var/lib/$NAME (sudo sh uninstall.sh --purge deletes it)."
fi
