ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE} AS runtime
RUN if ! command -v git || ! command -v openssl; then \
      apt-get update && apt-get install -y --no-install-recommends git ca-certificates openssl \
      && apt-get clean; fi
WORKDIR /opt/codify

FROM runtime AS sandbox
COPY apps/runner/sandbox/ ./sandbox/
USER 1000:1000

FROM runtime AS dependencies
RUN npm install --ignore-scripts --no-audit --no-fund -g pnpm@11.1.3
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json ./
COPY apps/control-plane/package.json ./apps/control-plane/
COPY apps/web/package.json ./apps/web/
COPY apps/runner/package.json ./apps/runner/
COPY packages/shared/package.json ./packages/shared/
COPY packages/sample/package.json ./packages/sample/
RUN pnpm install --frozen-lockfile --fetch-timeout=300000

FROM dependencies AS web
COPY apps/web/ ./apps/web/
COPY packages/shared/src/ ./packages/shared/src/
RUN pnpm build

FROM dependencies AS source
COPY apps/runner/ ./apps/runner/
COPY apps/control-plane/ ./apps/control-plane/
COPY packages/ ./packages/

FROM dependencies AS control
COPY apps/control-plane/ ./apps/control-plane/
COPY packages/shared/ ./packages/shared/
COPY --from=web /opt/codify/apps/web/dist ./apps/web/dist

FROM dependencies AS runner
COPY apps/runner/src/ ./apps/runner/src/
COPY packages/ ./packages/

FROM source AS tests
COPY tests/ ./tests/
CMD ["node","--test","--test-concurrency=1","tests/integration/*.test.ts"]
