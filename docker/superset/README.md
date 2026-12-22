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
3. Logs in to Azure with OIDC (`Superset` environment, `develop` only) and points the web app at `:$SHA`, which restarts it on that image

The Entra app `github-grottocenter-superset-deploy` trusts only `repo:GrottoCenter/grottocenter-api:environment:Superset` and holds Website Contributor on `grottocenter-superset` alone. Its IDs are `Superset` environment variables; there is no deploy secret.

## Base Image Upgrade

1. Read the [Superset changelog](https://github.com/apache/superset/blob/master/CHANGELOG.md) for breaking changes
2. Update `FROM apache/superset:<version>` in `Dockerfile`
3. Check that `psycopg2-binary` and `flask-cors` are still compatible
4. Build and run locally (`npm run superset:up`, or `docker build -t superset-test docker/superset/`)
5. Check that `superset_config.py` still holds: feature flags, theme tokens and CSP change between versions

## Manual Deployment

When you need to deploy outside of CI (e.g., hotfix, config change):

```bash
# 1. Build and push (from repo root)
TAG=$(git rev-parse HEAD)
docker buildx build --platform linux/amd64 \
  -t ghcr.io/grottocenter/superset:$TAG \
  docker/superset/ --push

# 2. Point the web app at that tag (restarts it on the new image)
az webapp config container set \
  --name grottocenter-superset \
  --resource-group grottocenter-api \
  --container-image-name ghcr.io/grottocenter/superset:$TAG
```

To roll back, run step 2 with the SHA of an earlier image. Registry credentials are already set on the app (`DOCKER_REGISTRY_SERVER_*`); to replace them, add `--docker-registry-server-url https://ghcr.io --docker-registry-server-user GrottoCenter --docker-registry-server-password "<GITHUB_PAT_WITH_READ_PACKAGES>"` to step 2 (prefer a machine/bot account's PAT so credentials don't depend on one person).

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

- The GHCR package is **private** — Azure needs a valid `gh auth token` to pull
- The `gh auth token` expires — if deploys fail with auth errors, re-run the `az webapp config container set` command with a fresh token
- Superset's metadata DB is separate from the Grottocenter app DB
- No Redis in prod — caching uses in-memory `SimpleCache`
