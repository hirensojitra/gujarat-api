# Deploying PostNew to the Contabo server

Pushing to `master` deploys automatically:

| Repo | Workflow | What it does |
|---|---|---|
| `gujarat-api` (backend) | `.github/workflows/deploy.yml` | Syntax-checks every `.js`, tests the deploy scripts, uploads the code, runs `npm install` only if `package.json` changed, restarts the API service, checks `GET /api/v1/district`. |
| `gujarat-info-new` (frontend) | `.github/workflows/deploy.yml` | `npm ci`, `ng build --configuration production` (SSR + prerender), checks the build calls `https://api.postnew.in`, uploads `dist/gujarat-uvach`, restarts the web service, checks `/`. |

Pull requests to `master` run the checks and the build, but never deploy.

**Never touched by a deploy:** the server's `.env`, `uploads/` (user images), `node_modules/`, the server's `package-lock.json`, and any `.git` folder.

**If a deploy fails its health check, it rolls back by itself** and the GitHub run goes red:
- API: restored from a backup in `/var/backups/postnew/api-*.tgz` (the last 5 are kept)
- Web: restored from the previous build, kept next to the live one as `<dist>.prev`

## How it works

GitHub Actions logs in as a `deploy` user with an SSH key. That user can't log in with a password. It can upload files to `~/incoming/` and run only these two root commands:

```
sudo -n /usr/local/sbin/postnew-deploy-api
sudo -n /usr/local/sbin/postnew-deploy-web
```

The service names and folders live on the server in `/etc/postnew-deploy.env`, so GitHub never needs root access.

## One-time setup

Run these on your Windows PC in PowerShell, from the `postnew` folder.

**1. Make a deploy key.** Press Enter twice when asked for a passphrase; Actions can't type one.

```powershell
ssh-keygen -t ed25519 -f "$HOME\.ssh\postnew_deploy" -C "github-actions-postnew"
```

**2. Copy the setup files and the public key to the server.** You'll be asked for the root password.

```powershell
scp -r backend\deploy root@194.163.138.203:/root/postnew-deploy
```

```powershell
scp "$HOME\.ssh\postnew_deploy.pub" root@194.163.138.203:/root/postnew-deploy/
```

**3. Run the setup on the server.** First list the services:

```powershell
ssh root@194.163.138.203 "bash /root/postnew-deploy/server-setup.sh"
```

Then run it again with the two service names it printed, API first. `-t` lets it ask for confirmation:

```powershell
ssh -t root@194.163.138.203 "bash /root/postnew-deploy/server-setup.sh API_SERVICE_NAME WEB_SERVICE_NAME"
```

It shows the folders and ports it detected and changes nothing until you answer `y`. It doesn't restart anything.

**4. Check that the deploy user works.** The output should list the two `postnew-deploy-*` commands.

```powershell
ssh -i "$HOME\.ssh\postnew_deploy" deploy@194.163.138.203 "sudo -n -l"
```

**5. Add three secrets to BOTH GitHub repos.** Go to **Settings → Secrets and variables → Actions → New repository secret**.

| Name | Value |
|---|---|
| `DEPLOY_HOST` | `194.163.138.203` |
| `DEPLOY_SSH_KEY` | The whole content of `$HOME\.ssh\postnew_deploy` (the private key, **not** `.pub`), including the `BEGIN`/`END` lines |
| `DEPLOY_KNOWN_HOSTS` | `194.163.138.203 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIC436nr7DnqFkCOvwAjDnuyH6H/QH+2m+ouejpLO8NrR` |

`DEPLOY_PORT` is optional; it defaults to 22.

To print the private key so you can copy it:

```powershell
Get-Content "$HOME\.ssh\postnew_deploy" -Raw
```

The `DEPLOY_KNOWN_HOSTS` value is the server's public host key. Its fingerprint, `SHA256:VSaDQKsjlw7C6Dk2Zuo8IThEBxgYKRFoYEJffdG/IUM`, matches the one your PC already trusts.

**6. Frontend: stop committing `dist/`.** CI builds it now, and `/dist` is already in `.gitignore`. This removes it from git and keeps your local copy:

```powershell
git -C frontend rm -r --cached dist
```

**7. Commit and push.** Commit the workflow, `deploy/`, `.gitattributes`, `angular.json` and `environment.prod.ts` changes to `master`, then push. Every commit on `master` goes live, so commit only what you want deployed.

**8. Stop updating these folders by hand on the server.** No more `git pull` or copying a `dist` in. A manual change would be overwritten by the next deploy.

## Day to day

- **Deploy:** push to `master`, or click **Actions → Deploy API / Build and deploy web → Run workflow**.
- **Roll back to an older version:** in Actions, open that commit's successful run and click **Re-run all jobs**. It redeploys that commit's code.
- **Require approval before deploys:** in **Settings → Environments → production**, add yourself as a required reviewer.
- **Change service names or paths:** edit `/etc/postnew-deploy.env` on the server.
- **Change the deploy scripts:** copy `deploy/` to the server again and rerun `server-setup.sh`. The installed copies are what run.

## Frontend environment files

| File | Used by | API |
|---|---|---|
| `src/environments/environment.ts` | `ng serve` (local) | `http://localhost:5000` |
| `src/environments/environment.prod.ts` | `ng build` (production, CI) | `https://api.postnew.in` |

You no longer need to edit `environment.ts` before a production build.

## Per-visitor limits (visitor addresses)

The API limits sign-in tries, sign-ups, code emails, poster-form saves and
requests per minute for each visitor address. It can only tell visitors apart
if the web server in front of it passes their address on.

**Check:** open https://api.postnew.in/api/v1/client-check in a browser.

- `"per_visitor_limits": "on"` and `your_address` is your own public address: all good.
- `"off"`: the web server isn't sending the address. Per-visitor limits are
  skipped (the per-account limits still work). Fix it in the web server's site
  config for `api.postnew.in`, inside the `location` that proxies to the API:

  ```nginx
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Real-IP       $remote_addr;
  ```

  then `nginx -t && systemctl reload nginx`.
- The header must be set by the web server as above. If it only passes on
  whatever the browser sent, visitors could fake their address.
- `"behind_cloudflare": true`: the address seen is Cloudflare's, shared by many
  visitors. Tell the developer before relying on per-visitor limits.

Settings (in the server's `.env`, optional): `TRUST_PROXY` (default `loopback`:
the web server runs on this machine) and `RATE_LIMIT_EXEMPT_IPS` (default the
server's own address, so its website rendering isn't limited).

## Sign-in sessions (HttpOnly cookie)

Signing in puts the session in the `pn_session` cookie on `api.postnew.in`.
It is HttpOnly (page scripts can't read it), Secure and SameSite=Lax. The API
only accepts it from the sites in `graphql/controllers/allowed-origins.js`, so
other sites can't make a browser use it. A session ends 30 days after sign-in
at the latest, however often it is renewed.

Browsers signed in before this change move over by themselves on their next
visit (their readable `token` cookie is swapped for `pn_session`, then deleted).

**About a week after deploying**, when open pages from before have gone, add
this to the server's `.env` and restart the API:

```
SESSION_BODY_TOKENS=off
```

Then no API answer contains a sign-in token at all. Until then, answers to
pages from before this change still include one.

## Two-step sign-in, alerts and the sign-in log

Anyone can turn on two-step sign-in in Settings, Security: after the password
(or Google, or a password reset) they enter a code from an authenticator app,
or one of 10 single-use recovery codes. The API makes its two tables
(`user_two_factor`, `sign_in_log`) itself; if its database user may not create
tables, run `database/security_tables.sql` once by hand.

Optional settings in the server's `.env`:

- `REQUIRE_ADMIN_TWO_STEP=on`: Owners and Administrators can't use admin
  tools until they turn two-step sign-in on (they can still sign in and turn
  it on). Turn this on only after your own account has it on.
- `TOTP_ENC_KEY=<long random text>`: the key that encrypts the stored app
  secrets. Without it, a key made from `JWT_SECRET` is used, so changing
  `JWT_SECRET` would make everyone's app codes stop working (they'd sign in with
  a recovery code and set it up again). Set it once and never change it.

Emails are sent for: password changed, added or reset; first sign-in with
Google; sign-in paused after 10 wrong passwords; two-step turned on or off; new
recovery codes; a recovery code used. The sign-in log keeps 90 days; each user
sees their own in Settings, Security, and an Owner can switch to all accounts.

## Changing the signing key (`JWT_SECRET`)

It should be at least 32 random characters (the API warns at startup if not).
To make one: `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.
Changing it signs everyone out and voids codes already emailed. If
`TOTP_ENC_KEY` isn't set, set it to the old `JWT_SECRET` value first (see above).

## Database certificate

The API encrypts its database connection but, by default, doesn't check the
database's certificate (it warns at startup). To check what works, on the
server, in the API folder:

```
node deploy/check-db-cert.js
```

It prints the line to add to `.env` (`DB_SSL_VERIFY=on`, or
`DB_SSL_CA=/path/to/ca.crt`), then restart the API. `DB_SSL=off` is only for a
database on the same machine.

## Website content policy (report-only)

The website sends a content policy in report-only mode: browsers block nothing
but report what they would block. After a week, look at the reports:

```
journalctl -u <api service> --since "7 days ago" | grep "CSP would block"
```

and send them to the developer, so the policy can be completed and enforced.
