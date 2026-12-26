# One image for every role. `web`, `worker` and `all` choose the process, and `chat ...` runs a command.

FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS manifests
WORKDIR /repo
COPY package.json bun.lock ./
COPY apps/server/package.json apps/server/
COPY apps/operator/package.json apps/operator/
COPY packages/widget/package.json packages/widget/
COPY ee/package.json ee/

FROM manifests AS install
RUN bun install --frozen-lockfile --ignore-scripts

FROM node:24-trixie-slim@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7 AS node-base

FROM node-base AS bundles
WORKDIR /repo
COPY --from=install /repo ./
# Only what the two bundles import, so a server-only change does not build them again.
COPY apps/operator apps/operator
COPY packages/widget packages/widget
COPY ee/operator ee/operator
COPY ee/plans.ts ee/
COPY apps/server/src/campaign-parts.ts apps/server/src/static-files.ts apps/server/src/
# Compressed here, because it takes seconds of CPU, and the server would do it again at each start.
RUN node --input-type=module -e " \
  const { buildWidget } = await import('./packages/widget/build.ts'); \
  const { buildOperator } = await import('./apps/operator/build.ts'); \
  const { writeCompressed } = await import('./apps/server/src/static-files.ts'); \
  await buildWidget('/out/widget'); \
  await buildOperator('/out/operator'); \
  await writeCompressed('/out/widget'); \
  await writeCompressed('/out/operator');"

# DB-IP's IP to Country Lite (CC BY 4.0, no account), for the live view's countries. This month's file
# comes out during the month, so the previous month's is the fallback. Without either, the image
# still builds, and countries are unknown.
FROM node-base AS geo
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates wget
RUN mkdir /geo \
  && current="$(date -u +%Y-%m)" \
  && for month in "$current" "$(date -u -d "$current-01 -1 day" +%Y-%m)"; do \
       timeout 60s wget -q --tries=1 -O /geo/country.mmdb.gz "https://download.db-ip.com/free/dbip-country-lite-$month.mmdb.gz" \
         && gunzip /geo/country.mmdb.gz && mv /geo/country.mmdb /geo/dbip-country-lite.mmdb && break; \
       rm -f /geo/country.mmdb.gz /geo/country.mmdb; \
     done; \
  ls /geo/dbip-country-lite.mmdb || echo "No DB-IP database: countries stay unknown."

FROM manifests AS production
# sharp's native parts come as packages for this architecture, so install scripts stay off.
# Hoisted, because the default store keeps every package in the lockfile. No peers, because the auth
# library lists build and test tools as optional peers, and Bun would install them.
RUN bun install --frozen-lockfile --production --ignore-scripts --linker=hoisted --omit=peer \
  && mkdir -p apps/server/node_modules ee/node_modules

FROM node-base
# Match the Postgres major version in compose.yaml. Debian's client-common supplies the
# signing key for the PostgreSQL repository, which packages this version for both architectures.
# The logs and caches go, because they differ in each build, and a server would download the layer
# again with each release.
RUN apt-get update \
  && apt-get upgrade -y --no-install-recommends \
  && apt-get install -y --no-install-recommends ca-certificates postgresql-client-common \
  && echo 'deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt trixie-pgdg main' > /etc/apt/sources.list.d/pgdg.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends postgresql-client-18 \
  && rm -rf /var/lib/apt/lists/* /var/log/* /var/cache/apt/*.bin /var/cache/ldconfig/aux-cache \
    /var/cache/debconf/*-old /var/lib/dpkg/*-old

# The server never uses npm or corepack, and the image scan finds their bundled packages.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
  && mkdir -p /data/images /data/backups \
  && chown -R node:node /data \
  && printf '#!/bin/sh\nexec node /app/apps/server/src/cli.ts "$@"\n' > /usr/local/bin/chat \
  && printf '#!/bin/sh\nif [ "$1" = chat ]; then shift; exec chat "$@"; fi\nexec node /app/apps/server/src/main.ts "$@"\n' > /usr/local/bin/dinghy \
  && chmod 755 /usr/local/bin/chat /usr/local/bin/dinghy
WORKDIR /app
COPY --from=production /repo/node_modules node_modules
COPY --from=production /repo/apps/server/node_modules apps/server/node_modules
COPY --from=production /repo/ee/node_modules ee/node_modules
COPY apps/server/package.json apps/server/
COPY apps/server/drizzle apps/server/drizzle
COPY apps/server/src apps/server/src
# The server shares the widget's limits, defaults and firstName from its shared.ts.
COPY packages/widget/package.json packages/widget/
COPY packages/widget/src packages/widget/src
# The server checks a widget.js URL's version with the build's hash.
COPY packages/widget/content-hash.ts packages/widget/
# Dinghy Cloud's code, under ee/LICENSE. It stays inactive unless the cloud's settings are set.
COPY ee/package.json ee/LICENSE ee/plans.ts ee/
COPY ee/server ee/server
# Admin notices format amounts as the billing page does.
COPY ee/operator/money.ts ee/operator/
COPY LICENSE LICENSE-NOTICE.md ./
COPY --from=bundles /out/widget public/widget
COPY --from=bundles /out/operator public/operator
COPY --from=geo /geo geo
RUN find apps/server/src ee/server -name '*.test.ts' -delete
ENV NODE_ENV=production \
    WIDGET_DIR=/app/public/widget \
    OPERATOR_DIR=/app/public/operator \
    STORAGE_DIR=/data/images \
    BACKUP_DIR=/data/backups \
    MIGRATIONS_DIR=/app/apps/server/drizzle \
    GEOIP_COUNTRY_FILE=/app/geo/dbip-country-lite.mmdb
USER node
EXPOSE 3000
# `web`, `worker` or `all` starts a process, and `chat ...` runs a command. The script uses exec, so
# Node becomes process 1, and `docker stop` reaches its signal handler with no shell in between.
ENTRYPOINT ["dinghy"]
CMD ["all"]
