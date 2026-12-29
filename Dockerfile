# ---------- build stage ----------
# better-sqlite3 and sharp publish Node 22 binaries for the supported Linux
# architectures, so installing a compiler toolchain here is unnecessary.  On
# Timeweb that apt step depended on a very slow Debian mirror and exhausted the
# complete 28-minute BuildKit allowance before npm even started.
FROM node:22-bookworm AS build
WORKDIR /app
ENV npm_config_audit=false \
    npm_config_fund=false \
    npm_config_loglevel=error \
    npm_config_update_notifier=false \
    npm_config_fetch_retries=5 \
    npm_config_fetch_retry_mintimeout=20000 \
    npm_config_fetch_retry_maxtimeout=120000

COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
  npm ci --no-audit --fund=false --no-update-notifier --loglevel=error

COPY strapi-catalog/package.json strapi-catalog/package-lock.json ./strapi-catalog/
RUN --mount=type=cache,target=/root/.npm \
  npm install --prefix strapi-catalog --no-audit --fund=false --no-update-notifier --loglevel=error

COPY . .
# VITE_* нужны только на этапе сборки. Используем нейтральное имя build-arg,
# чтобы buildkit не помечал публичный browser key как secret.
ARG YANDEX_MAPS_BROWSER_ARG
RUN VITE_YANDEX_MAPS_API_KEY="${YANDEX_MAPS_BROWSER_ARG}" npm run build

RUN npm prune --omit=dev --no-audit --fund=false --no-update-notifier --loglevel=error

# Keep originals and all linked CMS media, but exclude unassigned library variants
# from the runtime layer; identical files share hardlinks.
RUN node scripts/prepare-runtime-public.mjs . /app/runtime-public
RUN node scripts/partition-runtime-public.mjs /app/runtime-public /app/runtime-public-layers


# ---------- runtime stage ----------
FROM node:22-slim
WORKDIR /app

# Timeweb App Platform executes its container healthcheck through curl.
RUN apt-get update \
  && apt-get install -y --no-install-recommends curl \
  && rm -rf /var/lib/apt/lists/*

ARG GIT_SHA=dev
ENV NODE_ENV=production
ENV PORT=3000
ENV STRAPI_PORT=1337
ENV STRAPI_URL=http://127.0.0.1:1337
ENV APP_VERSION=${GIT_SHA}
ENV npm_config_audit=false \
    npm_config_fund=false \
    npm_config_loglevel=error \
    npm_config_update_notifier=false \
    npm_config_fetch_retries=5 \
    npm_config_fetch_retry_mintimeout=20000 \
    npm_config_fetch_retry_maxtimeout=120000

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./
COPY --from=build /app/server.cjs ./
COPY --from=build /app/lib ./lib
COPY --from=build /app/src/media/responsive-media-slots.json ./src/media/responsive-media-slots.json
COPY --from=build /app/dist ./dist

# Keep locally-authored Strapi content (seed/uploads/schemas/Admin) in the image,
# but do not copy the build-stage node_modules tree (~786MB / 866s on Timeweb).
COPY --from=build /app/strapi-catalog/package.json ./strapi-catalog/package.json
COPY --from=build /app/strapi-catalog/package-lock.json ./strapi-catalog/package-lock.json
RUN --mount=type=cache,target=/root/.npm \
  npm install --prefix strapi-catalog --omit=dev --no-audit --fund=false --no-update-notifier --loglevel=error \
  && rm -rf /root/.cache

COPY --from=build /app/strapi-catalog/dist ./strapi-catalog/dist
COPY --from=build /app/strapi-catalog/src ./strapi-catalog/src
COPY --from=build /app/strapi-catalog/config ./strapi-catalog/config
COPY --from=build /app/strapi-catalog/scripts ./strapi-catalog/scripts
COPY --from=build /app/strapi-catalog/types ./strapi-catalog/types
# Avoid a single multi-GB registry blob. Each copy merges disjoint paths.
COPY --from=build /app/runtime-public-layers/00/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/01/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/02/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/03/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/04/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/05/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/06/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/07/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/08/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/09/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/10/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/11/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/12/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/13/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/14/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/15/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/16/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/17/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/18/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/19/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/20/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/21/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/22/ ./strapi-catalog/public/
COPY --from=build /app/runtime-public-layers/23/ ./strapi-catalog/public/
COPY --from=build /app/strapi-catalog/database ./strapi-catalog/database
COPY --from=build /app/strapi-catalog/favicon.png ./strapi-catalog/favicon.png
COPY --from=build /app/strapi-catalog/jsconfig.json ./strapi-catalog/jsconfig.json
COPY --from=build /app/strapi-catalog/tsconfig.json ./strapi-catalog/tsconfig.json
COPY --from=build /app/scripts/start-services.sh ./scripts/start-services.sh

RUN mkdir -p /app/data/documents /app/data/strapi \
  && chmod +x /app/scripts/start-services.sh

EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=10 \
  CMD curl --fail --silent --show-error --max-time 3 "http://127.0.0.1:${PORT:-3000}/health"

CMD ["/app/scripts/start-services.sh"]
