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
