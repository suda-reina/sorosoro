# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=8787 \
    DATABASE_PATH=/data/sorosoro.sqlite \
    TRUST_PROXY=1
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends gosu \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system sorosoro \
 && useradd --system --gid sorosoro --home-dir /app sorosoro \
 && mkdir -p /data \
 && chown -R sorosoro:sorosoro /app /data
COPY --from=build --chown=sorosoro:sorosoro /app/package.json ./package.json
COPY --from=build --chown=sorosoro:sorosoro /app/node_modules ./node_modules
COPY --from=build --chown=sorosoro:sorosoro /app/dist ./dist
COPY --from=build --chown=sorosoro:sorosoro /app/dist-server ./dist-server
COPY --chown=root:root docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "dist-server/index.js"]
