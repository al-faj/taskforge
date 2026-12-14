# Stage 1: Build
FROM node:22-alpine AS builder

RUN corepack enable && corepack prepare pnpm@10.34.5 --activate

WORKDIR /app

# Copy dependency files first for better layer caching
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

# Copy Prisma schema and generation tooling
COPY prisma ./prisma
COPY prisma.config.ts ./
COPY scripts/prisma-client.mjs ./scripts/prisma-client.mjs

# Copy source code and build
COPY src ./src
COPY nest-cli.json tsconfig.json tsconfig.build.json ./
RUN pnpm build && \
    node -e "const fs=require('fs');const path=require('path');const dir=path.dirname(require.resolve('@prisma/client/package.json'));fs.cpSync(path.join(dir,'.prisma/client'),'/app/generated-prisma',{recursive:true})"

# Stage 2: Prepare production dependencies
FROM node:22-alpine AS production-deps

RUN corepack enable && corepack prepare pnpm@10.34.5 --activate

WORKDIR /app

# Install only production dependencies
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod

# Copy built artifacts and generated Prisma client
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/generated-prisma ./generated-prisma
COPY scripts/prisma-client.mjs ./scripts/prisma-client.mjs

RUN node -e "const fs=require('fs');const path=require('path');const dir=path.dirname(require.resolve('@prisma/client/package.json'));fs.cpSync('/app/generated-prisma',path.join(dir,'.prisma/client'),{recursive:true})" && \
    pnpm run prisma:sync && \
    rm -rf /app/generated-prisma

# Stage 3: Minimal application runtime
FROM node:22-alpine AS runtime

RUN apk upgrade --no-cache && \
    rm -rf /usr/local/lib/node_modules/npm \
           /usr/local/lib/node_modules/corepack \
           /root/.cache/node/corepack \
           /opt/yarn* && \
    rm -f /usr/local/bin/npm \
          /usr/local/bin/npx \
          /usr/local/bin/corepack \
          /usr/local/bin/pnpm \
          /usr/local/bin/pnpx \
          /usr/local/bin/yarn \
          /usr/local/bin/yarnpkg

WORKDIR /app

COPY --from=production-deps /app /app

# Create non-root user and group
RUN addgroup -S appgroup && adduser -S appuser -G appgroup
USER appuser

# Health check for the API server
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://127.0.0.1:3000/health/live || exit 1

EXPOSE 3000

# Default command runs the API server. Override CMD to run the worker:
#   docker run --rm my-image node dist/worker.js
# Or run the private AI verifier:
#   docker run --rm my-image node dist/verifier.js
CMD ["node", "dist/main.js"]
