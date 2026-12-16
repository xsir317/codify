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
COPY apps/runner/package.json ./apps/runner/
COPY packages/shared/package.json ./packages/shared/
COPY packages/sample/package.json ./packages/sample/
RUN pnpm install --frozen-lockfile

FROM dependencies AS app
COPY apps/ ./apps/
COPY packages/ ./packages/

FROM app AS tests
COPY tests/ ./tests/
CMD ["node","--test","--test-concurrency=1","tests/integration/*.test.ts"]
