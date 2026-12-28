# Engine image: compiled code and production dependencies only. No secret, no Git history.
# Built and published by .github/workflows/ci.yml, run by deploy/compose.yml.
FROM node:26-bookworm-slim AS base
# Needed by the Prisma query engine.
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./

FROM base AS build
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run engine:prisma:generate && npm run build

FROM base
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /app/dist ./dist
# Written in every manifest: the commit replaces the Git checkout, absent from the image.
ARG ENGINE_COMMIT
RUN echo "$ENGINE_COMMIT" | grep -qE '^[0-9a-f]{40}$'
ENV ENGINE_COMMIT=$ENGINE_COMMIT NODE_ENV=production
USER node
CMD ["node", "dist/interfaces/cli/report.js"]
