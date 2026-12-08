# Technician base product: one image serving the API and the built web app.
# Build from the repo root:  docker build -f deploy/Dockerfile -t technician:0.1.0 .
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages ./packages
COPY apps ./apps
RUN npm ci --no-audit --no-fund
RUN npm run build --workspace @technician/web

FROM node:22-alpine
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    TECHNICIAN_DATA_DIR=/data \
    WEB_DIST=/app/apps/web/dist
WORKDIR /app
COPY --from=build /app /app
RUN addgroup -S technician && adduser -S technician -G technician && mkdir -p /data && chown technician:technician /data
USER technician
VOLUME ["/data"]
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3001/api/health || exit 1
CMD ["npx", "tsx", "apps/api/src/main.ts"]
