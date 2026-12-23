#!/usr/bin/env bash
# Deploys the API from the CI upload folder into the live folder, restarts the
# systemd service, checks health, and rolls back on failure.
#
# Installed by server-setup.sh as /usr/local/sbin/postnew-deploy-api and run as
# root through sudo by the "deploy" user (GitHub Actions). Settings come from
# /etc/postnew-deploy.env, never from the caller.
set -Eeuo pipefail

CONF=/etc/postnew-deploy.env
# shellcheck source=/dev/null
source "$CONF"
: "${API_DIR:?API_DIR missing in $CONF}"
: "${API_SERVICE:?API_SERVICE missing in $CONF}"
: "${INCOMING_ROOT:?INCOMING_ROOT missing in $CONF}"
API_HEALTH_URL=${API_HEALTH_URL:-http://127.0.0.1:5000/api/v1/district}
BACKUP_ROOT=${BACKUP_ROOT:-/var/backups/postnew}
KEEP_BACKUPS=${KEEP_BACKUPS:-5}
if [ -n "${NODE_BIN_DIR:-}" ]; then export PATH="$NODE_BIN_DIR:$PATH"; fi

SRC="$INCOMING_ROOT/api"
log() { echo "[deploy-api $(date +%H:%M:%S)] $*"; }

exec 9>/run/lock/postnew-deploy-api.lock
flock -n 9 || { log "another API deploy is running"; exit 1; }

[ -f "$SRC/index.js" ] && [ -f "$SRC/package.json" ] || { log "upload incomplete: $SRC has no index.js/package.json"; exit 1; }
[ -d "$API_DIR" ] || { log "API_DIR $API_DIR does not exist"; exit 1; }

# Never written or deleted by a deploy: secrets, user uploads, installed modules,
# the server's own lockfile, a git checkout, logs.
KEEP=(--exclude=/.env --exclude=/uploads/ --exclude=/node_modules/ --exclude=/package-lock.json --exclude=/.git/ --exclude='*.log')

pkg_hash() { sha256sum "$API_DIR/package.json" 2>/dev/null | cut -d' ' -f1; }
health() {
  local code
  for _ in $(seq 1 "${HEALTH_TRIES:-30}"); do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$API_HEALTH_URL" || true)
    if [[ "$code" =~ ^2 ]]; then log "healthy ($API_HEALTH_URL -> $code)"; return 0; fi
    sleep 2
  done
  log "unhealthy ($API_HEALTH_URL -> ${code:-no answer})"
  return 1
}

# 1) Back up the current code (no node_modules/uploads/.git/.env)
mkdir -p "$BACKUP_ROOT"; chmod 700 "$BACKUP_ROOT"
BACKUP="$BACKUP_ROOT/api-$(date +%Y%m%d-%H%M%S).tgz"
tar -czf "$BACKUP" -C "$API_DIR" --exclude=./node_modules --exclude=./uploads --exclude=./.git --exclude=./.env .
log "backup: $BACKUP"

ROLLING_BACK=0
rollback() {
  [ "$ROLLING_BACK" = 1 ] && return
  ROLLING_BACK=1
  set +e
  log "ROLLING BACK to $BACKUP"
  local tmp; tmp=$(mktemp -d)
  tar -xzf "$BACKUP" -C "$tmp"
  local before; before=$(pkg_hash)
  rsync -a --delete "${KEEP[@]}" "$tmp/" "$API_DIR/"
  rm -rf "$tmp"
  if [ "$before" != "$(pkg_hash)" ]; then (cd "$API_DIR" && npm install --omit=dev --no-audit --no-fund); fi
  systemctl restart "$API_SERVICE"
  if health; then log "rolled back; previous version is running"; else log "previous version is ALSO unhealthy"; fi
  journalctl -u "$API_SERVICE" -n 40 --no-pager || true
  exit 1
}
trap rollback ERR

# 2) Copy the new code in
OLD_PKG=$(pkg_hash)
rsync -a --delete "${KEEP[@]}" "$SRC/" "$API_DIR/"
log "code synced into $API_DIR"

# 3) Install dependencies only when package.json changed
if [ "$OLD_PKG" != "$(pkg_hash)" ]; then
  log "package.json changed: npm install"
  (cd "$API_DIR" && npm install --omit=dev --no-audit --no-fund)
fi

# 4) Restart and check
systemctl restart "$API_SERVICE"
health || rollback
trap - ERR

# 5) Keep the newest backups only
ls -1t "$BACKUP_ROOT"/api-*.tgz 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm -f
log "done"
