# Backend Dockerfile - Node 20 LTS (production)
FROM node:20-bookworm-slim AS production

WORKDIR /app

# Install curl for healthcheck (slim image doesn't include it)
RUN apt-get update && apt-get install -y --no-install-recommends curl && rm -rf /var/lib/apt/lists/*

# Copy package manifests first to leverage Docker layer cache
COPY package*.json ./

# Install only production dependencies
RUN npm ci --omit=dev --no-audit --prefer-offline && npm cache clean --force

# Copy source
COPY . .

# Create a non-root user and drop privileges
RUN groupadd -r labmonitor && useradd -r -g labmonitor -d /app -s /sbin/nologin labmonitor \
    && mkdir -p /app/logs /app/uploads /app/screenshots \
    && chown -R labmonitor:labmonitor /app

# Expose port
EXPOSE 4000

# Healthcheck — readiness probe with timeout
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -sf http://localhost:4000/api/health/ready || exit 1

USER labmonitor
ENV NODE_ENV=production
CMD ["node", "index.js"]
