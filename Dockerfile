# syntax=docker/dockerfile:1
#
# The marketplace and its backend (frontend/: Next.js pages, API routes, SQLite)
# as one image. Built from the root of the repository, which is what
# docker-compose.yml does:
#
#   docker build -t playmeter .
#
# The image runs Next's standalone server: a server.js with exactly the files
# it needs, traced at build time (next.config.ts). It never loads
# next.config.ts, so there is no TypeScript, no dev dependency and no
# package manager at work when it runs. The off-chain library is bundled into
# the server's code; better-sqlite3 comes with its native binary.
#
# The image holds no secret. The chain provider key comes from the
# environment when the container starts (BLOCKFROST_PROJECT_ID or
# DEMETER_API_KEY), and the database is a file on a volume (DATABASE_PATH).

FROM node:22-bookworm-slim AS build
# better-sqlite3 downloads a prebuilt binary; these are for when there is none.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# The off-chain library: it bundles blueprint/plutus.json and compiles to dist/.
COPY blueprint/ blueprint/
COPY off-chain/package.json off-chain/package-lock.json off-chain/
RUN cd off-chain && npm ci --no-fund --no-audit --loglevel=error
COPY off-chain/ off-chain/
RUN cd off-chain && npm run build

# The app, which uses that library as the package kodesal-off-chain (a link to ../off-chain).
COPY frontend/package.json frontend/package-lock.json frontend/
RUN cd frontend && npm ci --no-fund --no-audit --loglevel=error
COPY .env ./
COPY frontend/ frontend/

# Fixed when the site is built, because the pages carry them:
#   CARDANO_NETWORK             the network; empty: the one in .env (preprod)
#   SITE_URL                    the site's public address, for link previews
#   NEXT_PUBLIC_MINUTE_SECONDS  for demos: seconds a billed minute lasts
ARG CARDANO_NETWORK=""
ARG SITE_URL=""
ARG NEXT_PUBLIC_MINUTE_SECONDS=""
ENV NEXT_TELEMETRY_DISABLED=1
RUN cd frontend \
    && for name in CARDANO_NETWORK SITE_URL NEXT_PUBLIC_MINUTE_SECONDS; do \
         eval "[ -n \"\${$name}\" ] || unset $name"; \
       done \
    && npm run build \
    && mkdir -p public \
    && test -f .next/standalone/frontend/server.js \
    && test -f .next/standalone/off-chain/deployments/preprod.json \
    && test ! -e .next/standalone/frontend/node_modules/typescript


FROM node:22-bookworm-slim
# HOSTNAME: Docker sets it to the container's id, and the server listens on it.
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    DATABASE_PATH=/var/lib/playmeter/cafe.sqlite
WORKDIR /app

# The standalone output keeps the repository's layout: the server in
# frontend/, the deployment record it reads in off-chain/deployments/. It
# leaves out the build's static files and public/, which the server serves.
# All of it belongs to root and is read-only for the user the server runs as.
COPY --from=build /app/frontend/.next/standalone ./
COPY --from=build /app/frontend/.next/static frontend/.next/static
COPY --from=build /app/frontend/public frontend/public

# The one place the server writes: the database's folder, which
# docker-compose.yml mounts from the host's /var/lib/playmeter.
RUN mkdir -p /var/lib/playmeter && chown node:node /var/lib/playmeter
VOLUME /var/lib/playmeter

USER node
WORKDIR /app/frontend
EXPOSE 3000
# Node has fetch; the image has neither curl nor wget.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server.js"]
