# Götterdämmerung server: serves the game page, runs the tick clock and the Telegram bot.
# No dependencies to install: it uses only what ships with Node.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY webapp ./webapp
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data
VOLUME /data
EXPOSE 8080
CMD ["node", "server/index.js"]
