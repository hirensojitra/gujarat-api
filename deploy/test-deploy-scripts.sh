#!/usr/bin/env bash
# Runs the real deploy scripts against throwaway folders, with a stand-in
# systemctl that starts small node apps, and checks:
#   - a good deploy goes live and keeps .env, uploads/, node_modules/, package-lock.json
#   - files removed from the repo are removed from the live folder
#   - a broken deploy fails the job and rolls back to the previous version
#   - old backups are pruned
# Needs: bash, node, rsync, curl, flock, tar. Used by CI before any real deploy.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
T=$(mktemp -d)
API_PORT=15731
WEB_PORT=15732
FAILS=0

cleanup() {
  for p in "$T"/svc/*.pid; do [ -f "$p" ] && kill "$(cat "$p")" 2>/dev/null || true; done
  rm -rf "$T"
}
trap cleanup EXIT

ok()   { echo "  ok   $*"; }
bad()  { echo "  FAIL $*"; FAILS=$((FAILS + 1)); }
expect() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

mkdir -p "$T/stubs" "$T/svc" "$T/bin" "$T/live" "$T/incoming/api" "$T/incoming/web"

# --- stand-in systemctl / journalctl -------------------------------------
cat > "$T/stubs/systemctl" <<EOF
#!/usr/bin/env bash
[ "\$1" = restart ] || exit 0
svc=\$2; pidf="$T/svc/\$svc.pid"
if [ -f "\$pidf" ]; then
  pid=\$(cat "\$pidf"); kill "\$pid" 2>/dev/null || true
  while kill -0 "\$pid" 2>/dev/null; do sleep 0.1; done
fi
# The app must not inherit the deploy script's lock (fd 9); real systemd never passes it on.
case "\$svc" in
  api-svc) (cd "$T/live/api" && exec node index.js 9>&-) > "$T/svc/api.log" 2>&1 & echo \$! > "\$pidf" ;;
  web-svc) (cd "$T/live/web" && exec node server/server.mjs 9>&-) > "$T/svc/web.log" 2>&1 & echo \$! > "\$pidf" ;;
esac
EOF
printf '#!/usr/bin/env bash\necho "(journal stand-in)"\n' > "$T/stubs/journalctl"
chmod +x "$T/stubs/"*
export PATH="$T/stubs:$PATH"

# --- the real scripts, pointed at the test folders -----------------------
for s in api web; do
  sed -e "s#/etc/postnew-deploy.env#$T/postnew-deploy.env#" -e "s#/run/lock/#$T/#" \
    "$HERE/postnew-deploy-$s.sh" > "$T/bin/deploy-$s"
  chmod +x "$T/bin/deploy-$s"
done
cat > "$T/postnew-deploy.env" <<EOF
API_SERVICE=api-svc
API_DIR=$T/live/api
API_HEALTH_URL=http://127.0.0.1:$API_PORT/api/v1/district
WEB_SERVICE=web-svc
WEB_DIST_DIR=$T/live/web
WEB_HEALTH_URL=http://127.0.0.1:$WEB_PORT/
INCOMING_ROOT=$T/incoming
NODE_BIN_DIR=
BACKUP_ROOT=$T/backups
KEEP_BACKUPS=2
HEALTH_TRIES=4
EOF

# --- tiny apps whose answer is the content of VERSION ---------------------
api_app() { # <dir> <version> [package version]
  mkdir -p "$1"
  echo "$2" > "$1/VERSION"
  printf '{"name":"t","version":"%s","private":true}\n' "${3:-1.0.0}" > "$1/package.json"
  cat > "$1/index.js" <<EOF
const v = require('fs').readFileSync(__dirname + '/VERSION', 'utf8').trim();
if (v === 'broken') process.exit(1);
require('http').createServer((q, s) => { s.writeHead(q.url === '/api/v1/district' ? 200 : 404); s.end(v); })
  .listen($API_PORT, '127.0.0.1');
EOF
}
web_app() { # <dir> <version>
  mkdir -p "$1/browser" "$1/server"
  echo "$2" > "$1/browser/index.html"
  cat > "$1/server/server.mjs" <<EOF
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
const v = readFileSync(new URL('../browser/index.html', import.meta.url), 'utf8').trim();
if (v === 'broken') process.exit(1);
createServer((q, s) => { s.writeHead(200); s.end(v); }).listen($WEB_PORT, '127.0.0.1');
EOF
}
api_says() { curl -s --max-time 3 "http://127.0.0.1:$API_PORT/api/v1/district" || true; }
web_says() { curl -s --max-time 3 "http://127.0.0.1:$WEB_PORT/" || true; }
reset_incoming() { rm -rf "$T/incoming/$1"; mkdir -p "$T/incoming/$1"; }

# --- live state before any deploy -----------------------------------------
api_app "$T/live/api" v1
echo "SECRET=1" > "$T/live/api/.env"
mkdir -p "$T/live/api/uploads/profile" "$T/live/api/node_modules/dep"
echo img > "$T/live/api/uploads/profile/user.png"
echo mod > "$T/live/api/node_modules/dep/index.js"
echo '{"lockfileVersion":3}' > "$T/live/api/package-lock.json"
echo old > "$T/live/api/removed-from-repo.js"
web_app "$T/live/web" v1
systemctl restart api-svc; systemctl restart web-svc; sleep 1

echo "API: good deploy"
reset_incoming api; api_app "$T/incoming/api" v2
if "$T/bin/deploy-api"; then ok "exit 0"; else bad "exit 0"; fi
expect "new version is live"            '[ "$(api_says)" = v2 ]'
expect ".env kept"                       '[ "$(cat "$T/live/api/.env")" = SECRET=1 ]'
expect "uploads kept"                    '[ -f "$T/live/api/uploads/profile/user.png" ]'
expect "node_modules kept"               '[ -f "$T/live/api/node_modules/dep/index.js" ]'
expect "server package-lock.json kept"   '[ -f "$T/live/api/package-lock.json" ]'
expect "file removed from repo is gone"  '[ ! -e "$T/live/api/removed-from-repo.js" ]'
expect "backup written"                  '[ "$(ls "$T/backups"/api-*.tgz | wc -l)" -ge 1 ]'

echo "API: broken deploy rolls back"
sleep 1  # backups are named by the second
reset_incoming api; api_app "$T/incoming/api" broken
if "$T/bin/deploy-api"; then bad "exit non-zero"; else ok "exit non-zero"; fi
expect "previous version is live again"  '[ "$(api_says)" = v2 ]'
expect "live code restored"              '[ "$(cat "$T/live/api/VERSION")" = v2 ]'
expect "uploads still kept"              '[ -f "$T/live/api/uploads/profile/user.png" ]'
expect ".env still kept"                 '[ "$(cat "$T/live/api/.env")" = SECRET=1 ]'

echo "API: package.json change runs npm install, old backups pruned"
sleep 1
reset_incoming api; api_app "$T/incoming/api" v3 1.0.1
if "$T/bin/deploy-api"; then ok "exit 0"; else bad "exit 0"; fi
expect "v3 is live"                      '[ "$(api_says)" = v3 ]'
expect "only KEEP_BACKUPS=2 backups"     '[ "$(ls "$T/backups"/api-*.tgz | wc -l)" -eq 2 ]'

echo "API: incomplete upload is refused"
reset_incoming api
if "$T/bin/deploy-api"; then bad "exit non-zero"; else ok "exit non-zero"; fi
expect "v3 still live"                   '[ "$(api_says)" = v3 ]'

echo "Web: good deploy"
reset_incoming web; web_app "$T/incoming/web" v2
echo stale > "$T/live/web/browser/old-chunk.js"
if "$T/bin/deploy-web"; then ok "exit 0"; else bad "exit 0"; fi
expect "new build is live"               '[ "$(web_says)" = v2 ]'
expect "old chunk removed"               '[ ! -e "$T/live/web/browser/old-chunk.js" ]'
expect "previous build kept as .prev"    '[ "$(cat "$T/live/web.prev/browser/index.html")" = v1 ]'

echo "Web: broken deploy rolls back"
reset_incoming web; web_app "$T/incoming/web" broken
if "$T/bin/deploy-web"; then bad "exit non-zero"; else ok "exit non-zero"; fi
expect "previous build is live again"    '[ "$(web_says)" = v2 ]'

echo
if [ "$FAILS" -eq 0 ]; then echo "All deploy-script checks passed."; else echo "$FAILS check(s) failed."; exit 1; fi
