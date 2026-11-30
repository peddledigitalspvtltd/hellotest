FROM node:20-alpine AS build

# Reuse verified downloads and bound registry retries on unreliable connections.
ARG NPM_CONFIG_FETCH_RETRIES=5
ARG NPM_CONFIG_FETCH_RETRY_FACTOR=2
ARG NPM_CONFIG_FETCH_RETRY_MINTIMEOUT=1000
ARG NPM_CONFIG_FETCH_RETRY_MAXTIMEOUT=15000
ARG NPM_CONFIG_FETCH_TIMEOUT=120000
ARG NPM_CONFIG_MAXSOCKETS=4
ARG NPM_CONFIG_PREFER_OFFLINE=true

WORKDIR /app

COPY services/platform/frontend/package*.json ./services/platform/frontend/
# Avoid esbuild's install-time binary rewrite/exec (ETXTBSY on Docker).
# Keep its platform package and validate the native API after npm exits.
RUN --mount=type=cache,id=hellotest-npm,target=/root/.npm,sharing=locked npm ci --prefix services/platform/frontend --ignore-scripts --include=optional --no-audit --no-fund \
    && node -e "const esbuild = require('./services/platform/frontend/node_modules/esbuild'); esbuild.transformSync('const value: number = 1', { loader: 'ts' }); console.log('Verified esbuild ' + esbuild.version);"

# Keep these manifests and install commands aligned with the API capability UI
# stage so BuildKit can share the dependency layers across both builds.
COPY package.json package-lock.json ./
COPY services/platform/package.json ./services/platform/package.json
COPY services/mcp/package.json ./services/mcp/package.json
COPY services/testing/package.json ./services/testing/package.json
COPY services/knowledge/package.json ./services/knowledge/package.json
COPY services/manual/package.json ./services/manual/package.json
COPY services/dashboard/package.json ./services/dashboard/package.json
COPY services/automation/package.json ./services/automation/package.json
COPY services/agentic/package.json ./services/agentic/package.json
COPY services/chatbot/package.json ./services/chatbot/package.json
COPY services/ai/package.json ./services/ai/package.json
COPY services/trace/package.json ./services/trace/package.json
COPY services/integration/package.json ./services/integration/package.json
COPY services/contracts/package.json ./services/contracts/package.json
RUN --mount=type=cache,id=hellotest-npm,target=/root/.npm,sharing=locked npm ci --ignore-scripts --no-audit --no-fund

COPY services ./services
WORKDIR /app/services/platform/frontend
ARG HELLOTEST_DEBUG_SOURCEMAPS=false
ENV HELLOTEST_DEBUG_SOURCEMAPS=$HELLOTEST_DEBUG_SOURCEMAPS
RUN npm run build:all

FROM nginx:1.27-alpine

RUN apk add --no-cache jq

WORKDIR /usr/share/nginx/html

COPY --from=build /app/services/platform/frontend/dist ./
COPY --from=build /app/services/platform/frontend/dist-admin /usr/share/nginx/admin
COPY services/platform/frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY services/platform/frontend/docker-entrypoint.sh /docker-entrypoint.d/40-hellotest-runtime-config.sh
COPY services/platform/frontend/public/runtime-config.js /usr/share/nginx/html/runtime-config.js

RUN chmod +x /docker-entrypoint.d/40-hellotest-runtime-config.sh

EXPOSE 80 81
