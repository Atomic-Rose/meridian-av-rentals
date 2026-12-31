# Three images from one file:
#   tools  - full node_modules plus scripts/ and db/, for migrations and seed data
#   runner - the standalone Next.js server only (no dev dependencies, no SQL tooling)
# docker-compose.yml uses both. On a VM, build the runner with:
#   docker build --target runner -t meridian-app .

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS builder
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# The build imports the database and auth modules but never connects.
# These placeholders exist only for this step; real values are set at runtime.
RUN DATABASE_URL=postgres://build:build@localhost:5432/build \
    BETTER_AUTH_SECRET=build-time-placeholder-not-used-at-runtime \
    BETTER_AUTH_URL=http://localhost:3000 \
    npm run build

FROM deps AS tools
COPY scripts ./scripts
COPY db ./db
CMD ["npm", "run", "db:setup"]

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=deps --chown=node:node /app/node_modules/ldapts ./node_modules/ldapts
COPY --from=deps --chown=node:node /app/node_modules/strict-event-emitter-types ./node_modules/strict-event-emitter-types
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
COPY --from=builder --chown=node:node /app/public ./public
USER node
EXPOSE 3000
CMD ["node", "server.js"]
