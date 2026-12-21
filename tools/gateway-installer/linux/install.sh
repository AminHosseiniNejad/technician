#!/bin/sh
# LogiPulse gateway for Linux (v0.20): installs or upgrades the systemd service logipulse-gateway.
#
#   sudo sh install.sh [--port 8088] [--proxy http://proxy:8080] [--proxy-bypass .plant.local] [--no-start]
#
#   --proxy URL          only if this network reaches the internet through a proxy (http://user:pass@host:port
#                        if it needs a login); used for the HTTPS connection to LogiPulse only, never for the PLC.
#                        Stored in /var/lib/logipulse-gateway/proxy.json (service user only). "--proxy none" removes it.
#   --proxy-bypass LIST  hosts that go direct (comma-separated hosts or .domains)
#
#   /opt/logipulse-gateway/        node/ (official Node.js build), app/gateway.mjs, licences/, README.txt
#   /var/lib/logipulse-gateway/    pairing, PLC passwords, buffer, OPC UA certificates (0700, the service user only)
#   user logipulse-gateway         system user without login or home
#
# An upgrade keeps the pairing and the port. The gateway only opens outbound connections; its page is on
# 127.0.0.1 only (open it through SSH, see README.txt).
set -eu

NAME=logipulse-gateway
PREFIX=/opt/$NAME
UNIT=/etc/systemd/system/$NAME.service
HERE=$(cd "$(dirname "$0")" && pwd)
PORT=
START=yes
PROXY=
PROXY_SET=no
BYPASS=

while [ $# -gt 0 ]; do
  case "$1" in
    --port) PORT=${2:-}; shift 2 ;;
    --port=*) PORT=${1#--port=}; shift ;;
    --proxy) PROXY=${2:-}; PROXY_SET=yes; shift 2 ;;
    --proxy=*) PROXY=${1#--proxy=}; PROXY_SET=yes; shift ;;
    --proxy-bypass) BYPASS=${2:-}; shift 2 ;;
    --proxy-bypass=*) BYPASS=${1#--proxy-bypass=}; shift ;;
    --no-start) START=no; shift ;;
    -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

fail() { echo "install.sh: $*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || fail "run as root (sudo sh install.sh)"
[ "$(uname -s)" = Linux ] || fail "this package is for Linux"

# the package's architecture (from its Node.js archive) must match this machine
NODE_TGZ=$(ls "$HERE"/node-v*-linux-*.tar.gz 2>/dev/null | head -n 1)
[ -n "$NODE_TGZ" ] || fail "the Node.js archive is missing from $HERE"
case "$NODE_TGZ" in
  *-linux-arm64.tar.gz) WANT=aarch64 ;;
  *-linux-x64.tar.gz) WANT=x86_64 ;;
  *) fail "unexpected Node.js archive $NODE_TGZ" ;;
esac
[ "$(uname -m)" = "$WANT" ] || fail "this package is for $WANT, this machine is $(uname -m)"
for f in app/gateway.mjs $NAME.service; do [ -f "$HERE/$f" ] || fail "$f is missing from $HERE"; done
command -v systemctl >/dev/null 2>&1 || fail "systemd is required"

# port: option, else the one installed before, else 8088
if [ -z "$PORT" ] && [ -f "$UNIT" ]; then
  PORT=$(sed -n 's/^Environment=GATEWAY_PORT=\([0-9][0-9]*\)$/\1/p' "$UNIT")
fi
PORT=${PORT:-8088}
case "$PORT" in ''|*[!0-9]*) fail "--port must be a number" ;; esac
{ [ "$PORT" -ge 1024 ] && [ "$PORT" -le 65535 ]; } || fail "--port must be between 1024 and 65535"

if ! id -u $NAME >/dev/null 2>&1; then
  NOLOGIN=$(command -v nologin || echo /usr/sbin/nologin)
  if command -v useradd >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell "$NOLOGIN" $NAME
  else
    addgroup -S $NAME && adduser -S -D -H -h /nonexistent -s "$NOLOGIN" -G $NAME $NAME
  fi
  echo "created system user $NAME"
fi

if systemctl is-active --quiet $NAME 2>/dev/null; then
  echo "stopping the running gateway for the upgrade"
  systemctl stop $NAME
fi

# new files next to the old ones, then swap, so a failed copy leaves the installed version working
NEW=$PREFIX.new
rm -rf "$NEW"
mkdir -p "$NEW/node" "$NEW/app" "$NEW/licences"
tar -xzf "$NODE_TGZ" -C "$NEW/node" --strip-components=1 --no-same-owner
cp "$HERE/app/gateway.mjs" "$NEW/app/"
[ -d "$HERE/licences" ] && cp "$HERE"/licences/* "$NEW/licences/"
[ -f "$HERE/README.txt" ] && cp "$HERE/README.txt" "$NEW/"
cp "$HERE/uninstall.sh" "$NEW/" 2>/dev/null || true
"$NEW/node/bin/node" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' \
  || fail "the bundled Node.js does not run on this machine"
chown -R root:root "$NEW"
chmod -R u=rwX,go=rX "$NEW"
rm -rf "$PREFIX.old"
[ -d "$PREFIX" ] && mv "$PREFIX" "$PREFIX.old"
mv "$NEW" "$PREFIX"
rm -rf "$PREFIX.old"

# proxy (after the program is in place, so a failed install changes nothing): written only when --proxy is
# given; an upgrade without it keeps the saved one
DATA=/var/lib/$NAME
json_escape() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
if [ "$PROXY_SET" = yes ]; then
  case "$PROXY" in *' '*) fail "--proxy must not contain spaces" ;; esac
  # the gateway's own check, with the bundled Node.js, so a bad value is refused here and not at every start
  if [ -n "$PROXY" ] && [ "$PROXY" != none ]; then
    P="$PROXY" "$PREFIX/node/bin/node" -e 'const r=process.env.P;try{const u=new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(r)?r:"http://"+r);if(!/^https?:$/.test(u.protocol)||!u.hostname)throw 0}catch{process.exit(1)}' \
      || fail "--proxy is not a valid http://host:port URL (write special characters in the password URL-encoded, e.g. @ as %40)"
  fi
  mkdir -p "$DATA"
  chown $NAME:$NAME "$DATA"
  chmod 0700 "$DATA"
  if [ -z "$PROXY" ] || [ "$PROXY" = none ]; then
    rm -f "$DATA/proxy.json"
    echo "proxy: none (direct)"
  else
    (umask 077; printf '{\n  "proxy": "%s",\n  "noProxy": "%s"\n}\n' "$(json_escape "$PROXY")" "$(json_escape "$BYPASS")" > "$DATA/proxy.json.tmp")
    chown $NAME:$NAME "$DATA/proxy.json.tmp"
    chmod 0600 "$DATA/proxy.json.tmp"
    mv "$DATA/proxy.json.tmp" "$DATA/proxy.json"
    echo "proxy: $(printf '%s' "$PROXY" | sed 's#//[^/@]*:[^/@]*@#//***@#')${BYPASS:+ (not for: $BYPASS)}"
  fi
fi

sed "s/@PORT@/$PORT/" "$HERE/$NAME.service" > "$UNIT.tmp"
chmod 0644 "$UNIT.tmp"
mv "$UNIT.tmp" "$UNIT"
systemctl daemon-reload
systemctl enable $NAME >/dev/null 2>&1 || systemctl enable $NAME
[ "$START" = yes ] && systemctl restart $NAME

VERSION=$(sed -n 's/^Version: //p' "$PREFIX/README.txt" 2>/dev/null || true)
echo ""
echo "LogiPulse gateway ${VERSION:-} installed: $PREFIX, data in /var/lib/$NAME"
[ "$START" = yes ] && echo "Service: $(systemctl is-active $NAME 2>/dev/null || true)   (logs: journalctl -u $NAME -f)"
echo ""
echo "Next, from your PC: ssh -L $PORT:127.0.0.1:$PORT <user>@$(hostname)"
echo "then open http://127.0.0.1:$PORT/ and paste the pairing code from LogiPulse"
echo "(Online -> Settings -> Pair a gateway)."
