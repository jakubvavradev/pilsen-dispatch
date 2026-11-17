# =============================================================================
#  PILSEN TACTICAL DISPATCH — image for NAS
#  Two-stage build: Node builds the static files, nginx serves them
#  and also acts as a proxy for Overpass and Nominatim (the only two sources without CORS).
# =============================================================================

# ---------- 1) build ----------
FROM node:22-alpine AS build
WORKDIR /app

# dependencies separately, so the layer is cached and rebuilds are fast
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
# .env is not copied into the image; values can be passed as build arguments
ARG VITE_MAP_ANTIALIAS=auto
ARG VITE_RADAR=false
ARG VITE_AUDIO=true
ENV VITE_MAP_ANTIALIAS=$VITE_MAP_ANTIALIAS \
    VITE_RADAR=$VITE_RADAR \
    VITE_AUDIO=$VITE_AUDIO
RUN npm run build

# ---------- 2) runtime ----------
FROM nginx:1.27-alpine AS runtime

# curl for the healthcheck
RUN apk add --no-cache curl tzdata \
 && cp /usr/share/zoneinfo/Europe/Prague /etc/localtime \
 && echo "Europe/Prague" > /etc/timezone

COPY --from=build /app/dist /usr/share/nginx/html
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://localhost/healthz || exit 1

CMD ["nginx", "-g", "daemon off;"]
