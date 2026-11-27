FROM node:24-bookworm-slim
WORKDIR /app
COPY . .
RUN npm ci && npm run build
USER node
EXPOSE 3100
CMD ["node","--import","tsx","apps/api/src/server.ts"]
