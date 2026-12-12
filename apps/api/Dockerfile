# Multi-stage build for the API (Express + Prisma + ingestion worker).
FROM node:22-slim AS base
WORKDIR /app
# openssl is needed by Prisma's query engine at runtime.
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*

# --- deps: install all workspace deps using the lockfile ---
FROM base AS deps
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci

# --- build: compile shared + api, generate Prisma client ---
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN npm run build -w @docchat/shared
RUN npm run build -w @docchat/api

# --- runtime ---
FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/apps/api/prisma ./apps/api/prisma
# The compiled client lives beside the code that imports it: dist/db/prisma.js
# resolves ../generated to dist/generated. (tsc doesn't emit the plain-JS client,
# so copy it in. The Linux query engine is generated in the build stage.)
COPY --from=build /app/apps/api/src/generated ./apps/api/dist/generated
WORKDIR /app/apps/api
EXPOSE 4000
# migrate (owner) -> create app role & grants (owner) -> run server (app role)
CMD ["npm", "run", "start"]
