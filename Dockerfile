# VantPad: Oberfläche bauen, dann Server mit fertiger Oberfläche ausliefern.
FROM node:24-bookworm-slim AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM node:24-bookworm-slim
ENV NODE_ENV=production \
    VANTPAD_CONFIG=/data/vantpad.config.json \
    VANTPAD_WEB=/app/web/dist \
    PORT=8420
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
# tsx (Laufzeit für TypeScript) steht in devDependencies, daher vollständige Installation
RUN npm ci --include=dev --no-audit --no-fund && npm cache clean --force
COPY server/ ./
COPY --from=web /src/web/dist /app/web/dist
# Konfiguration und Einrichtungsschlüssel liegen im Volume /data
RUN mkdir -p /data && chown node:node /data
USER node
WORKDIR /data
EXPOSE 8420
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8420)+'/api/setup/status').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "/app/server/node_modules/tsx/dist/cli.mjs", "/app/server/src/index.ts"]
