# syntax=docker/dockerfile:1
#
# The marketplace and its backend (frontend/: Next.js pages, API routes, SQLite)
# as one image, with the off-chain library built into it. Built from the root
# of the repository, which is what docker-compose.yml does:
#
#   docker build -t playmeter .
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
RUN cd off-chain && npm run build && npm prune --omit=dev --no-fund --no-audit --loglevel=error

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
    && npm prune --omit=dev --no-fund --no-audit --loglevel=error \
    && rm -rf .next/cache


FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    DATABASE_PATH=/var/lib/playmeter/cafe.sqlite
WORKDIR /app

# The same layout as the repository: the app finds the network in ../.env and
# the public record of the deployment in ../off-chain/deployments.
COPY --from=build /app/.env ./
COPY --from=build /app/off-chain/package.json off-chain/
COPY --from=build /app/off-chain/dist off-chain/dist
COPY --from=build /app/off-chain/node_modules off-chain/node_modules
COPY --from=build /app/off-chain/deployments off-chain/deployments
COPY --from=build /app/frontend/package.json /app/frontend/next.config.ts frontend/
COPY --from=build /app/frontend/node_modules frontend/node_modules
COPY --from=build --chown=node:node /app/frontend/.next frontend/.next

# The database's folder; docker-compose.yml puts the host's /var/lib/playmeter here.
RUN mkdir -p /var/lib/playmeter && chown node:node /var/lib/playmeter
VOLUME /var/lib/playmeter

USER node
WORKDIR /app/frontend
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:3000/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "node_modules/next/dist/bin/next", "start", "--hostname", "0.0.0.0", "--port", "3000"]
