FROM node:20-alpine

# Install libvips dependencies for Sharp
RUN apk add --no-cache vips-dev build-base python3

WORKDIR /app

# Copy root configurations and shared services
COPY package.json ./
COPY shared/ ./shared/

# Copy local worker files
COPY workers/local-worker/package.json ./workers/local-worker/
WORKDIR /app/workers/local-worker
RUN npm install --omit=dev

COPY workers/local-worker/src/ ./src/

ENV NODE_ENV=production
CMD ["node", "src/worker.js"]
