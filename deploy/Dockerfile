# Tagzon base product: one image serving the API and the built web app.
# Build from the repo root:  docker build -f deploy/Dockerfile -t tagzon:0.1.0 .
# The image's user stays "technician": it owns the files in existing data volumes.
#
# The customer image contains no TypeScript source and no source maps: the API is bundled and minified by
# apps/api/build.mjs, the web app is built without source maps, and only production npm dependencies are installed.

# 1. Build: full install with dev tools, bundle the API, build the web app.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY apps ./apps
# v0.14: the TIA export helper, handed out in the TIA export kit (copied next to the API bundle by build.mjs)
COPY tools/tia-export/Export-ToTagzon.ps1 ./tools/tia-export/Export-ToTagzon.ps1
RUN npm ci --no-audit --no-fund
RUN npm run build --workspace @tagzon/web && npm run build --workspace @tagzon/api
# Only the manifests are needed for the production install below (no source).
RUN tar -cf /manifests.tar package.json package-lock.json $(find apps packages -mindepth 2 -maxdepth 2 -name package.json)

# 2. Production dependencies only: what the bundle imports (API deps, and fast-xml-parser via @tagzon/parser).
FROM node:22-alpine AS deps
WORKDIR /app
COPY --from=build /manifests.tar /manifests.tar
RUN tar -xf /manifests.tar && rm /manifests.tar \
 && npm ci --omit=dev --no-audit --no-fund --ignore-scripts -w @tagzon/api -w @tagzon/parser \
 && rm -rf node_modules/@tagzon

# 3. Runtime: bundled API, built web app, production node_modules. Nothing else.
FROM node:22-alpine
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    TAGZON_DATA_DIR=/data \
    WEB_DIST=/app/web
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/apps/api/dist ./api
COPY --from=build /app/apps/web/dist ./web
RUN addgroup -S technician && adduser -S technician -G technician && mkdir -p /data && chown technician:technician /data
USER technician
VOLUME ["/data"]
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3001/api/health || exit 1
# Reset a password inside the container: docker compose exec app node api/resetPassword.js <username>
CMD ["node", "api/main.js"]
