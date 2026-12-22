# Superset (BI Tool) — Grottocenter

Apache Superset instance for the Scientific Data module.

- **Production URL**: https://bi.grottocenter.org
- **Azure App Service**: `grottocenter-superset` (resource group: `grottocenter-api`)
- **Image registry**: `ghcr.io/grottocenter/superset`
- **Base image**: `apache/superset:6.1.0`

## Local Development

> **Prerequisite:** The main Grottocenter stack must be running first (`npm run dev:up`) so that
> the `grottocenter_default` Docker network exists. Alternatively, create it manually:
> `docker network create grottocenter_default`

```bash
npm run dev:up          # Start the main app stack (PostgreSQL + Typesense)
npm run superset:up     # Start Superset + Redis (http://localhost:8088, admin / admin)
```

## Required Setup: Public Role Permissions

Embedded dashboards use guest tokens that run under the `Public` role (`GUEST_ROLE_NAME` in
`superset_config.py`). In a fresh Superset install, this role has **no permissions**, so embedded
charts will return 403 errors until you grant access.

After first boot, log in as admin and configure the `Public` role:

1. Go to **Settings → List Roles → Public**
2. Add these permissions:
   - `datasource access on [Grottocenter_PostgreSQL].(id:1)` (or the relevant database)
   - `datasource access` on each dataset used by embedded dashboards (e.g., `v_measurement_wide`)
3. Save the role

Alternatively, via CLI inside the container:

```bash
docker exec grotto-superset superset fab add-permission-role \
  --role Public \
  --permission-name "datasource_access" \
  --resource-name "[Grottocenter_PostgreSQL].(id:1)"
```

> **Note:** The embedding path (guest token + dashboard UUID) bypasses the `published` flag,
> but researchers with direct Superset access need the dashboard to be `published: true` to see it
> in the dashboard list.

## Configuration

- `superset_config.py` — Superset settings (branding, CSP, CORS, caching, features)
- `branding/` — Logo SVG and favicon (copied into the image at build)
- `startup.sh` — Container entrypoint (migrations, admin creation, server start)

## Deployment (CI)

On push to `develop` with changes in `docker/superset/**`, the GitHub Actions workflow (`.github/workflows/superset.yml`) automatically:

1. Builds the image for `linux/amd64`
2. Pushes to `ghcr.io/grottocenter/superset:latest` and `:$SHA`
3. Logs in to Azure with OIDC (`Superset` environment, `develop` only) and points the web app at the digest it just pushed (`superset@sha256:…`, not the `:$SHA` tag, which a re-run or another push can overwrite), which restarts it on that image
4. Waits until https://bi.grottocenter.org/static/assets/version.txt returns this build's version, `$SHA-<run id>-<run attempt>` (the Dockerfile writes it from the `GIT_SHA` build arg), and `/health` answers, and fails after 15 minutes otherwise. The version is unique per build, so a re-run of the same commit cannot pass on the container it replaces

Runs share the `superset-deploy` concurrency group, so two deploys never overlap. Re-running an older run still deploys its older SHA.

The Entra app `github-grottocenter-superset-deploy` trusts only `repo:GrottoCenter/grottocenter-api:environment:Superset` and holds Website Contributor on `grottocenter-superset` alone. Its IDs are `Superset` environment variables; there is no deploy secret.

## Base Image Upgrade

1. Read the [Superset changelog](https://github.com/apache/superset/blob/master/CHANGELOG.md) for breaking changes
2. Update `FROM apache/superset:<version>` in `Dockerfile`
3. Check that `psycopg2-binary` and `flask-cors` are still compatible
4. Build and run locally (`npm run superset:up`, or `docker build -t superset-test docker/superset/`)
5. Check that `superset_config.py` still holds: feature flags, theme tokens and CSP change between versions

## Manual Deployment

When you need to deploy outside of CI (e.g., hotfix, config change):

Use a tag of its own: `docker buildx build` uses the working tree, uncommitted changes included, so reusing a commit SHA would overwrite the image CI built for that commit.

```bash
# 1. Build and push (from repo root)
TAG="manual-$(git rev-parse --short HEAD)-$(date -u +%Y%m%d%H%M%S)"
docker buildx build --platform linux/amd64 \
  --build-arg GIT_SHA="$TAG" \
  -t "ghcr.io/grottocenter/superset:$TAG" \
  docker/superset/ --push

# 2. Point the web app at that tag (restarts it on the new image)
az webapp config container set \
  --name grottocenter-superset \
  --resource-group grottocenter-api \
  --container-image-name "ghcr.io/grottocenter/superset:$TAG"

# 3. Wait until this prints the tag (the old container answers meanwhile)
curl -s "https://bi.grottocenter.org/static/assets/version.txt?t=$(date +%s)"
```

### Rollback

Only commits whose push ran the workflow have an image, and a push of several commits tags only its head. List the SHAs that were built and deployed:

```bash
gh run list --repo GrottoCenter/grottocenter-api --workflow superset.yml \
  --branch develop --status success --json headSha,createdAt,displayTitle
```

Then run steps 2 and 3 above with `TAG=<headSha>`; for a CI image, step 3 prints a version that starts with that SHA (`<headSha>-<run id>-<run attempt>`). A tag can have been overwritten since that run; the run's `Build and push` log prints the digest it pushed, and step 2 accepts `superset@sha256:<digest>` in place of `superset:$TAG` to deploy exactly that image. Images built before `version.txt` was added do not serve it: for those, check `az webapp config container show` and https://bi.grottocenter.org/health instead.

### Registry credentials

The GHCR package is private, so the app pulls with the `DOCKER_REGISTRY_SERVER_*` settings: a PAT with `read:packages`, preferably from a machine/bot account so the credentials don't depend on one person. To replace it (a deploy fails with a pull or auth error), read the token without echoing it, so it stays out of the shell history:

```bash
read -rs TOKEN
az webapp config container set \
  --name grottocenter-superset \
  --resource-group grottocenter-api \
  --container-image-name "$(az webapp config show --name grottocenter-superset \
    --resource-group grottocenter-api --query linuxFxVersion -o tsv | sed 's/^DOCKER|//')" \
  --docker-registry-server-url https://ghcr.io \
  --docker-registry-server-user GrottoCenter \
  --docker-registry-server-password "$TOKEN"
unset TOKEN
```

## Troubleshooting

```bash
# View live logs
az webapp log tail --name grottocenter-superset --resource-group grottocenter-api

# Force restart
az webapp restart --name grottocenter-superset --resource-group grottocenter-api

# Check current image
az webapp config container show --name grottocenter-superset --resource-group grottocenter-api
```

## Environment Variables (Azure App Settings)

| Variable                   | Purpose                                                       |
| -------------------------- | ------------------------------------------------------------- |
| `SQLALCHEMY_DATABASE_URI`  | Superset metadata DB (PostgreSQL on Azure)                    |
| `SUPERSET_SECRET_KEY`      | Flask session encryption                                      |
| `SUPERSET_SSO_SECRET`      | SSO signing secret; must match `SSO_SALT_SUPERSET` on the API |
| `SUPERSET_ADMIN_USERNAME`  | Admin account username                                        |
| `SUPERSET_ADMIN_PASSWORD`  | Admin account password                                        |
| `SUPERSET_ADMIN_EMAIL`     | Admin account email                                           |
| `SESSION_COOKIE_SECURE`    | Set to `true` in production (HTTPS); defaults to `false`      |
| `REDIS_URL`                | Redis connection; empty means in-memory `SimpleCache`         |
| `WEBSITES_PORT`            | `8088`                                                        |
| `DOCKER_REGISTRY_SERVER_*` | GHCR pull credentials                                         |

## Notes

- The GHCR package is **private** — when the pull token expires, deploys fail; replace it as described in [Registry credentials](#registry-credentials)
- Superset's metadata DB is separate from the Grottocenter app DB
- No Redis in prod — caching uses in-memory `SimpleCache`
