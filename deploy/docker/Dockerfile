FROM node:20-alpine
WORKDIR /app
COPY server/server.mjs ./server.mjs
ENV PORT=8787 TRIAL_DATA_FILE=/data/trials.json
VOLUME ["/data"]
EXPOSE 8787
CMD ["node", "server.mjs"]
