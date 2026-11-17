# =============================================================================
#  PILSEN TACTICAL DISPATCH — obraz pro NAS
#  Dvoufázový build: Node sestaví statické soubory, nginx je servíruje
#  a zároveň dělá proxy pro Overpass a Nominatim (jediné dva zdroje bez CORS).
# =============================================================================

# ---------- 1) build ----------
FROM node:22-alpine AS build
WORKDIR /app

# závislosti zvlášť, ať se vrstva cachuje a rebuild je rychlý
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
# .env se do obrazu nekopíruje; hodnoty jdou předat build argumenty
ARG VITE_MAP_ANTIALIAS=auto
ARG VITE_RADAR=false
ARG VITE_AUDIO=true
ENV VITE_MAP_ANTIALIAS=$VITE_MAP_ANTIALIAS \
    VITE_RADAR=$VITE_RADAR \
    VITE_AUDIO=$VITE_AUDIO
RUN npm run build

# ---------- 2) běh ----------
FROM nginx:1.27-alpine AS runtime

# curl kvůli healthchecku
RUN apk add --no-cache curl tzdata \
 && cp /usr/share/zoneinfo/Europe/Prague /etc/localtime \
 && echo "Europe/Prague" > /etc/timezone

COPY --from=build /app/dist /usr/share/nginx/html
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://localhost/healthz || exit 1

CMD ["nginx", "-g", "daemon off;"]
