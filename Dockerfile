FROM ghcr.io/nginx/nginx-unprivileged:1.30.8-alpine@sha256:00dd7b9d89a7683b2681184cbaa9535aa98d93d3a138ddd9ad323a16f000e35c
USER 0
RUN apk upgrade --no-cache
COPY web/ /usr/share/nginx/html/
USER 101:101
EXPOSE 8080
