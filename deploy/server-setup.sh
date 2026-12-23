#!/usr/bin/env bash
# One-time server setup for GitHub Actions deploys. Run as root ON THE SERVER:
#
#   bash server-setup.sh                       # list the node systemd services and stop
#   bash server-setup.sh <api-service> <web-service>
#
# What it does (it asks before changing anything):
#   - reads each service's folder, node path and port from systemd
#   - writes /etc/postnew-deploy.env with those values
#   - installs /usr/local/sbin/postnew-deploy-api and postnew-deploy-web
#   - creates a "deploy" user that GitHub Actions logs in as (SSH key only, no
#     password, no shell tricks) and lets it run ONLY those two scripts as root
#   - installs rsync if missing
# It does not stop, restart or change the services themselves.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
DEPLOY_USER=deploy
CONF=/etc/postnew-deploy.env

[ "$(id -u)" -eq 0 ] || { echo "Run as root."; exit 1; }

node_services() {
  systemctl list-units --type=service --state=running --no-legend --plain | awk '{print $1}' | while read -r u; do
    local es; es=$(systemctl show -p ExecStart --value "$u" 2>/dev/null || true)
    if echo "$es" | grep -qE 'node|npm'; then
      printf '  %-35s dir=%s\n      %s\n' "$u" "$(systemctl show -p WorkingDirectory --value "$u")" \
        "$(echo "$es" | sed -E 's/.*argv\[\]=([^;]*);.*/\1/')"
    fi
  done
}

if [ $# -lt 2 ]; then
  echo "Running systemd services that start node/npm:"
  node_services
  echo
  echo "Re-run with the two service names:  bash $0 <api-service> <web-service>"
  exit 0
fi

API_SERVICE=$1
WEB_SERVICE=$2
for s in "$API_SERVICE" "$WEB_SERVICE"; do
  systemctl cat "$s" >/dev/null 2>&1 || { echo "No systemd service named $s"; exit 1; }
done

argv() { systemctl show -p ExecStart --value "$1" | sed -E 's/.*argv\[\]=([^;]*);.*/\1/' | sed -E 's/ +$//'; }
wdir() { systemctl show -p WorkingDirectory --value "$1"; }
envport() { systemctl show -p Environment --value "$1" | tr ' ' '\n' | sed -n 's/^PORT=//p' | head -1; }
abspath() { case "$2" in /*) echo "$2";; *) echo "${1%/}/$2";; esac; }

# API folder = WorkingDirectory, or the folder of the .js file it starts
API_ARGV=$(argv "$API_SERVICE"); API_WD=$(wdir "$API_SERVICE")
API_JS=$(echo "$API_ARGV" | tr ' ' '\n' | grep -E '\.js$' | head -1 || true)
API_DIR=${API_WD:-}
if [ -z "$API_DIR" ] && [ -n "$API_JS" ]; then API_DIR=$(dirname "$API_JS"); fi
API_PORT=$(envport "$API_SERVICE"); API_PORT=${API_PORT:-5000}

# Web build folder = two levels above .../server/server.mjs
WEB_ARGV=$(argv "$WEB_SERVICE"); WEB_WD=$(wdir "$WEB_SERVICE")
WEB_MJS=$(echo "$WEB_ARGV" | tr ' ' '\n' | grep -E 'server/server\.mjs$' | head -1 || true)
WEB_DIST_DIR=""
if [ -n "$WEB_MJS" ]; then WEB_DIST_DIR=$(dirname "$(dirname "$(abspath "${WEB_WD:-/}" "$WEB_MJS")")"); fi
WEB_PORT=$(envport "$WEB_SERVICE"); WEB_PORT=${WEB_PORT:-4000}

# node/npm the API service uses (matters when node comes from nvm)
NODE_BIN=$(echo "$API_ARGV" | awk '{print $1}')
NODE_BIN_DIR=""
if [[ "$NODE_BIN" == */node || "$NODE_BIN" == */npm ]]; then NODE_BIN_DIR=$(dirname "$NODE_BIN"); fi

echo "Detected:"
echo "  API service    $API_SERVICE   ($API_ARGV)"
echo "  API_DIR        ${API_DIR:-<not found>}"
echo "  API health     http://127.0.0.1:$API_PORT/api/v1/district"
echo "  Web service    $WEB_SERVICE   ($WEB_ARGV)"
echo "  WEB_DIST_DIR   ${WEB_DIST_DIR:-<not found>}"
echo "  Web health     http://127.0.0.1:$WEB_PORT/"
echo "  node bin dir   ${NODE_BIN_DIR:-<from PATH>}"
[ -n "$API_DIR" ] && [ -f "$API_DIR/index.js" ] || { echo "API_DIR has no index.js: fix the service or edit $CONF by hand afterwards."; }
[ -n "$WEB_DIST_DIR" ] && [ -f "$WEB_DIST_DIR/server/server.mjs" ] || { echo "WEB_DIST_DIR has no server/server.mjs: fix the service or edit $CONF by hand afterwards."; }
echo
read -r -p "Apply this setup? [y/N] " ok
[ "${ok,,}" = "y" ] || { echo "Nothing changed."; exit 0; }

command -v rsync >/dev/null || { apt-get update -qq && apt-get install -y -qq rsync; }
command -v flock >/dev/null || { echo "flock (util-linux) is missing"; exit 1; }

# deploy user (key-only login)
if ! id "$DEPLOY_USER" >/dev/null 2>&1; then
  useradd --create-home --shell /bin/bash "$DEPLOY_USER"
  passwd -l "$DEPLOY_USER" >/dev/null
fi
DEPLOY_HOME=$(getent passwd "$DEPLOY_USER" | cut -d: -f6)
INCOMING_ROOT="$DEPLOY_HOME/incoming"
install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$DEPLOY_HOME/.ssh" "$INCOMING_ROOT" "$INCOMING_ROOT/api" "$INCOMING_ROOT/web"

PUB=""
if [ -f "$HERE/postnew_deploy.pub" ]; then PUB=$(cat "$HERE/postnew_deploy.pub"); fi
if [ -z "$PUB" ]; then read -r -p "Paste the deploy PUBLIC key (ssh-ed25519 ...): " PUB; fi
[[ "$PUB" == ssh-* ]] || { echo "That is not an SSH public key."; exit 1; }
AK="$DEPLOY_HOME/.ssh/authorized_keys"
touch "$AK"
grep -qF "$PUB" "$AK" || echo "no-port-forwarding,no-agent-forwarding,no-X11-forwarding $PUB" >> "$AK"
chown "$DEPLOY_USER:$DEPLOY_USER" "$AK"; chmod 600 "$AK"

# settings (read by the deploy scripts as root)
umask 077
cat > "$CONF" <<EOF
# Written by server-setup.sh on $(date -Iseconds). Edit by hand if needed.
API_SERVICE=$API_SERVICE
API_DIR=$API_DIR
API_HEALTH_URL=http://127.0.0.1:$API_PORT/api/v1/district
WEB_SERVICE=$WEB_SERVICE
WEB_DIST_DIR=$WEB_DIST_DIR
WEB_HEALTH_URL=http://127.0.0.1:$WEB_PORT/
INCOMING_ROOT=$INCOMING_ROOT
NODE_BIN_DIR=$NODE_BIN_DIR
BACKUP_ROOT=/var/backups/postnew
KEEP_BACKUPS=5
EOF
chmod 600 "$CONF"

install -m 755 -o root -g root "$HERE/postnew-deploy-api.sh" /usr/local/sbin/postnew-deploy-api
install -m 755 -o root -g root "$HERE/postnew-deploy-web.sh" /usr/local/sbin/postnew-deploy-web

SUDOERS=/etc/sudoers.d/postnew-deploy
TMP=$(mktemp)
echo "$DEPLOY_USER ALL=(root) NOPASSWD: /usr/local/sbin/postnew-deploy-api, /usr/local/sbin/postnew-deploy-web" > "$TMP"
visudo -cf "$TMP" >/dev/null
install -m 440 -o root -g root "$TMP" "$SUDOERS"; rm -f "$TMP"

echo
echo "Done. Settings: $CONF"
echo "GitHub Actions should log in as '$DEPLOY_USER' and run:"
echo "  sudo -n /usr/local/sbin/postnew-deploy-api   (API)"
echo "  sudo -n /usr/local/sbin/postnew-deploy-web   (web)"
echo "Server host key fingerprints (compare with the DEPLOY_KNOWN_HOSTS secret):"
for k in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf "$k"; done
