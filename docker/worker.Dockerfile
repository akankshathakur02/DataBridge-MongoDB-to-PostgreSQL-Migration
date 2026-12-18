FROM node:22.13.0-alpine AS base
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/migration-core/package.json packages/migration-core/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/cli/package.json apps/cli/
COPY apps/web/package.json apps/web/

RUN npm ci --ignore-scripts

COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps/worker ./apps/worker
COPY sql ./sql
COPY fixtures ./fixtures

RUN npm run build --workspace=@databridge/shared --workspace=@databridge/migration-core --workspace=@databridge/worker

FROM node:22.13.0-alpine
WORKDIR /app
ENV NODE_ENV=production
USER node

COPY --from=base --chown=node:node /app/node_modules ./node_modules
COPY --from=base --chown=node:node /app/package.json ./
COPY --from=base --chown=node:node /app/packages ./packages
COPY --from=base --chown=node:node /app/apps/worker ./apps/worker
COPY --from=base --chown=node:node /app/sql ./sql
COPY --from=base --chown=node:node /app/fixtures ./fixtures

CMD ["node", "apps/worker/dist/index.js"]
