FROM node:24-bookworm-slim
WORKDIR /app
COPY . .
RUN npm ci \
    && npx playwright install --with-deps chromium-headless-shell \
    && npm run build \
    && npm prune --omit=dev \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /app/data
EXPOSE 3000
CMD ["node", "dist/server.js"]
