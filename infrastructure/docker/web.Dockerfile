FROM node:24-bookworm-slim AS builder
WORKDIR /app
COPY package*.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/db/package.json packages/db/package.json
RUN npm ci --ignore-scripts
COPY . .
RUN npx vite build apps/web

FROM nginx:1.27-alpine
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html
COPY infrastructure/nginx/default.conf.template /opt/cinezo/nginx.conf.template
COPY infrastructure/nginx/start.sh /start-cinezo.sh
RUN chmod 755 /start-cinezo.sh && chown -R nginx:nginx /usr/share/nginx/html
EXPOSE 8080
CMD ["/start-cinezo.sh"]
