# syntax=docker/dockerfile:1
# Production image for cloud deployment (docs/CLOUD_DEPLOYMENT.md). Multi-stage, runs as the
# unprivileged "node" user, contains no secrets. FFmpeg is not bundled (Debian's build is GPL);
# mount an LGPL build and set FFMPEG_PATH to enable video rendering.
FROM node:22-bookworm-slim AS build
WORKDIR /src
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm build \
 && node scripts/release/package.mjs /out

FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    API_HOST=0.0.0.0 \
    API_PORT=3000 \
    WEB_DIST_DIR=/app/web \
    ASSET_STORAGE_DIR=/data/assets
COPY --from=build /out/app /app/app
COPY --from=build /out/web /app/web
COPY --from=build /out/deploy /app/deploy
COPY --from=build /out/VERSION /out/LICENSE /app/
RUN mkdir -p /data/assets && chown node:node /data/assets
USER node
WORKDIR /app/app
VOLUME ["/data/assets"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/v1/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "--enable-source-maps", "dist/main.js"]
