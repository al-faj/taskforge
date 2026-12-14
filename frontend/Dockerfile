# Stage 1: Build
FROM node:22-alpine AS builder

RUN corepack enable && corepack prepare pnpm@10.34.5 --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

COPY . .
ARG VITE_GRAPHQL_URL=http://localhost:3000/graphql
ENV VITE_GRAPHQL_URL=$VITE_GRAPHQL_URL

ARG VITE_AI_PLANNER_ENABLED=false
ENV VITE_AI_PLANNER_ENABLED=$VITE_AI_PLANNER_ENABLED

# The browser bundle also defaults closed. Enabling the backend alone must not
# expose integration UI or callback behavior.
ARG VITE_GITHUB_INTEGRATION_ENABLED=false
ENV VITE_GITHUB_INTEGRATION_ENABLED=$VITE_GITHUB_INTEGRATION_ENABLED

ARG VITE_AI_ASSISTANT_ENABLED=false
ENV VITE_AI_ASSISTANT_ENABLED=$VITE_AI_ASSISTANT_ENABLED

ARG VITE_WORKFLOW_AUTOMATION_ENABLED=false
ENV VITE_WORKFLOW_AUTOMATION_ENABLED=$VITE_WORKFLOW_AUTOMATION_ENABLED

RUN pnpm build

# Stage 2: Serve with nginx
FROM nginx:alpine

RUN apk upgrade --no-cache

COPY --from=builder /app/dist /usr/share/nginx/html

COPY nginx.conf /etc/nginx/nginx.conf

USER nginx

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://127.0.0.1:8080/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
