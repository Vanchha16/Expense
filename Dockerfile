# One image: builds the web app, then runs the API which also serves it. Data is a SQLite file in /data.
FROM node:22-alpine AS web
WORKDIR /app/web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM node:22-alpine
ENV NODE_ENV=production DB_PATH=/data/money.db AUDIO_DIR=/data/audio
# ffmpeg converts uploaded meeting recordings to WAV for transcription.
RUN apk add --no-cache ffmpeg
WORKDIR /app/server
COPY server/package*.json ./
RUN npm ci --omit=dev
COPY server/src ./src
COPY --from=web /app/web/dist /app/web/dist
# Starts as root only to make sure the data folder (often a volume mounted as root, as on Railway)
# belongs to the app user, then drops to that unprivileged user before anything else runs (src/start.js).
RUN mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 4000
CMD ["node", "--disable-warning=ExperimentalWarning", "src/start.js"]
