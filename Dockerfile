# syntax=docker/dockerfile:1
# Container image for the HTTP transport. stdio mode is normally run locally and
# does not need this image.
#
# Build:  docker build -t gitbook-mcp .
# Run:    docker run --rm -p 3000:3000 \
#           -e GITBOOK_TOKEN=gb_api_xxx -e GITBOOK_HTTP_AUTH_TOKEN=$(openssl rand -hex 32) \
#           -e GITBOOK_HTTP_ALLOWED_HOSTS=mcp.example.com \
#           gitbook-mcp
#
# This image binds 0.0.0.0, so DNS-rebinding protection rejects any request whose
# Host header is not localhost/127.0.0.1. For proxied/hosted access you MUST set
# GITBOOK_HTTP_ALLOWED_HOSTS to the public host(s) clients/proxy send (else 403).
#
# Note: `--ignore-scripts` on install — otherwise the package's `prepare` script
# (npm run build) would fire during `npm ci`, before sources are copied.

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

FROM node:22-alpine AS runtime
ENV NODE_ENV=production \
    GITBOOK_TRANSPORT=http \
    GITBOOK_HTTP_HOST=0.0.0.0 \
    GITBOOK_HTTP_PORT=3000
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
EXPOSE 3000
# Unauthenticated /healthz is served regardless of GITBOOK_HTTP_AUTH_TOKEN.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.GITBOOK_HTTP_PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
