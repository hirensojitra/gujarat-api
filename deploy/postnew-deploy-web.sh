#!/usr/bin/env bash
# Deploys the Angular SSR build (dist/gujarat-uvach: browser/ + server/) from the
# CI upload folder into the live folder, restarts the systemd service, checks
# health, and rolls back to the previous build on failure.
#
# Installed by server-setup.sh as /usr/local/sbin/postnew-deploy-web and run as
# root through sudo by the "deploy" user (GitHub Actions). Settings come from
# /etc/postnew-deploy.env, never from the caller.
set -Eeuo pipefail

CONF=/etc/postnew-deploy.env
# shellcheck source=/dev/null
source "$CONF"
: "${WEB_DIST_DIR:?WEB_DIST_DIR missing in $CONF}"
: "${WEB_SERVICE:?WEB_SERVICE missing in $CONF}"
: "${INCOMING_ROOT:?INCOMING_ROOT missing in $CONF}"
WEB_HEALTH_URL=${WEB_HEALTH_URL:-http://127.0.0.1:${WEB_PORT:-4000}/}

SRC="$INCOMING_ROOT/web"
LIVE="${WEB_DIST_DIR%/}"
PREV="$LIVE.prev"
log() { echo "[deploy-web $(date +%H:%M:%S)] $*"; }

exec 9>/run/lock/postnew-deploy-web.lock
flock -n 9 || { log "another web deploy is running"; exit 1; }

[ -f "$SRC/server/server.mjs" ] && [ -d "$SRC/browser" ] || { log "upload incomplete: $SRC needs server/server.mjs and browser/"; exit 1; }

health() {
  local code
  for _ in $(seq 1 "${HEALTH_TRIES:-30}"); do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$WEB_HEALTH_URL" || true)
    if [[ "$code" =~ ^[23] ]]; then log "healthy ($WEB_HEALTH_URL -> $code)"; return 0; fi
    sleep 2
  done
  log "unhealthy ($WEB_HEALTH_URL -> ${code:-no answer})"
  return 1
}

# 1) Keep the current build as the rollback copy
if [ -d "$LIVE" ]; then
  rm -rf "$PREV"
  cp -a "$LIVE" "$PREV"
  log "previous build kept at $PREV"
fi

ROLLING_BACK=0
rollback() {
  [ "$ROLLING_BACK" = 1 ] && return
  ROLLING_BACK=1
  set +e
  if [ -d "$PREV" ]; then
    log "ROLLING BACK to $PREV"
    rsync -a --delete "$PREV/" "$LIVE/"
    systemctl restart "$WEB_SERVICE"
    if health; then log "rolled back; previous build is running"; else log "previous build is ALSO unhealthy"; fi
  else
    log "no previous build to roll back to"
  fi
  journalctl -u "$WEB_SERVICE" -n 40 --no-pager || true
  exit 1
}
trap rollback ERR

# 2) Copy the new build in, restart, check
mkdir -p "$LIVE"
rsync -a --delete "$SRC/" "$LIVE/"
log "build synced into $LIVE"
systemctl restart "$WEB_SERVICE"
health || rollback
trap - ERR
log "done"
