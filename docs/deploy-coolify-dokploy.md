# Coolify and Dokploy

Both platforms run Dinghy's `compose.yaml` from a release tag as it is, and put their own proxy, Traefik, in front of it. We tested an install, chat, image uploads, a backup and an upgrade on Coolify 4.7 and Dokploy 0.32. We did not test their Let's Encrypt certificates, because our test servers had no public domain. If a step does not work for you, write to `hello@dinghy.chat` or open an issue.

- [Deploy on Coolify](#coolify)
- [Deploy on Dokploy](#dokploy)

New installations share [daily usage reports](self-hosting.md#usage-reports) by default. Set `DINGHY_TELEMETRY=false` before deployment to disable reports.

Before you start, point your domain, such as `chat.example.com`, at the server.

## Coolify

1. In your project, add a **Public Git Repository** with the address `https://github.com/dinghy-chat/dinghy`, and select **Check repository**.
2. Set the build pack to **Docker Compose** and the Compose file to `/compose.yaml`. Select **Continue**.
3. On the **Git Source** page, change the branch from `main` to a release tag, such as `v0.106.0`, and save. Coolify locks the branch until the resource exists.
4. On the **Domains** page, give the `app` service the domain `https://chat.example.com:3000`. The `:3000` tells Coolify's proxy which container port to use. It does not appear in the address people open. If the page does not list `app`, load the Compose file first.
5. Add the environment variable `CHAT_DOMAIN` with your domain, such as `chat.example.com`. If something else on the server uses port 3000, also set `DINGHY_PORT` to a free port, such as `3100`.
6. Deploy. `init` and `migrate` do their work and exit, which is normal.
7. [Create your account](#create-your-account).

## Dokploy

1. Create a **Compose** service, of the type Docker Compose and not Stack.
2. Set its provider to **Git**, with the repository `https://github.com/dinghy-chat/dinghy.git`, a release tag as the branch, such as `v0.106.0`, and the Compose path `./compose.yaml`.
3. Set these environment variables. Dokploy itself uses port 3000, so without `DINGHY_PORT` the deployment fails with `Bind for 0.0.0.0:3000 failed`.

   ```sh
   CHAT_DOMAIN=chat.example.com
   DINGHY_PORT=3100
   ```

4. Under **Domains**, add your domain for the `app` service with container port 3000, and turn on HTTPS.
5. Deploy. `init` and `migrate` do their work and exit, which is normal.
6. [Create your account](#create-your-account).

## Create your account

1. Open a terminal on the `app` container and run `chat setup`. It prints a sign-in link, which works once for 15 minutes, the tag for your site, and a backup key to keep away from this server.
2. Restart the `app` container, which turns on browser notifications.
3. Open `/readyz` on your domain. Look for `"postgres":"ok"` and `"valkey":"ok"`.
4. Sign in, put the tag on your site, and send a message from the widget. It appears in the inbox at once.

## Settings

Set `CHAT_DOMAIN` and the other [settings](self-hosting.md#settings) as environment variables on the platform, and deploy again after a change.

- Do not set `COMPOSE_PROFILES`. The platform's proxy owns ports 80 and 443, and Dinghy's own Caddy would fail to start on them.
- Do not add a password for Postgres. The `init` service makes the secrets on the first start.
- If your domain goes through Cloudflare's proxy too, set `TRUSTED_PROXY_HOPS` to 2.
- After you set `SMTP_URL` and `MAIL_FROM`, run `chat test-email you@example.com` in a terminal on the `app` container to check them.

## Backups

These platforms do not make Dinghy's nightly backup. Add it once, in a shell on the server.

1. Find the folder that holds the Compose file and its `.env`. On Coolify, it is `/data/coolify/applications/<id>`. On Dokploy, it is `/etc/dokploy/compose/<name>/code`. The `<id>` or `<name>` is also the project name in `docker compose ls`.
2. Make a backup now. It prints the path of the file.

   ```sh
   cd <folder>
   docker compose -p <project> run --rm -T migrate chat backup
   ```

3. Put this line in `/etc/cron.d/dinghy` to make one every night:

   ```text
   17 3 * * * root cd <folder> && { docker compose -p <project> run --rm -T migrate chat backup || logger -p user.err -t dinghy-backup 'The nightly Dinghy backup FAILED.'; } 2>&1 | logger -t dinghy-backup
   ```

The backup stays on this server. To keep a copy elsewhere, set `BACKUP_S3_*`. [Backups](self-hosting.md#backups) has the details.

## Upgrades

Read [the changelog](../CHANGELOG.md), change the branch to the new release tag, and deploy again. Your data stays. If the release changes how data is stored, `migrate` makes a backup first, and its log has the path.
