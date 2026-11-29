# Next.js frontend (standalone output). Build context: ./frontend
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-alpine AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
# API_BASE_URL (the FastAPI origin the BFF calls) and COOKIE_SECURE are read at runtime.
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
# `public/` is optional: the app has none today, so create it and copy it only when present.
RUN mkdir -p public && chown node:node public
USER node
EXPOSE 3000
# Not "/": a page visit without a cookie creates a guest account (src/proxy.ts), so probing "/" every 30 s
# would create about 2,880 guest accounts a day. /api/health/live creates nothing and also proves this
# server can reach the API.
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health/live >/dev/null || exit 1
CMD ["node", "server.js"]
