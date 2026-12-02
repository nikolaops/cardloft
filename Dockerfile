FROM node:24-alpine AS team
WORKDIR /app
RUN apk upgrade --no-cache \
    && mkdir -p /var/lib/cardloft \
    && chown 1000:1000 /var/lib/cardloft
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js workspace.js local-auth.js oidc.js ./
COPY web/ ./web/
USER 1000:1000
EXPOSE 8080
CMD ["node", "server.js"]

FROM ghcr.io/nginx/nginx-unprivileged:1.30.8-alpine@sha256:00dd7b9d89a7683b2681184cbaa9535aa98d93d3a138ddd9ad323a16f000e35c AS standalone
USER 0
RUN apk upgrade --no-cache
COPY web/ /usr/share/nginx/html/
USER 101:101
EXPOSE 8080
