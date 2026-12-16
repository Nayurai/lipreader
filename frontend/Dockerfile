# LipReader-Frontend: Vite-Build, ausgeliefert von Caddy (automatisches HTTPS)

# glibc-Image, weil Vite 8 (Rolldown) und TypeScript 7 native Binärdateien mitbringen
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Öffentliche Adresse für og:image / og:url (absolute URLs)
ARG PUBLIC_URL=https://localhost
ENV VITE_PUBLIC_URL=${PUBLIC_URL}
# prebuild kopiert die MediaPipe-WASM-Dateien und lädt face_landmarker.task
RUN npm run build

FROM caddy:2-alpine
COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv
EXPOSE 80 443 443/udp
