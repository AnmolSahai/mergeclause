# syntax=docker/dockerfile:1

FROM node:22-slim AS build
WORKDIR /src
RUN corepack enable && corepack prepare pnpm@10.33.4 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
RUN pnpm install --frozen-lockfile
RUN pnpm --filter mergeclause-core build \
 && pnpm --filter mergeclause-mcp build \
 && pnpm --filter mergeclause build
RUN pnpm --filter mergeclause deploy --legacy --prod /opt/mergeclause

FROM node:22-slim
RUN groupadd --gid 10001 mergeclause \
 && useradd --uid 10001 --gid mergeclause --create-home --home-dir /home/mergeclause mergeclause \
 && mkdir -p /work \
 && chown mergeclause:mergeclause /work
COPY --from=build /opt/mergeclause /opt/mergeclause
# pnpm deploy --legacy does not link this package's own bin. Point the
# commands at the built files. Node resolves their dependencies from there.
RUN chmod a+x /opt/mergeclause/dist/index.js /opt/mergeclause/node_modules/mergeclause-mcp/dist/bin.js \
 && ln -sf /opt/mergeclause/dist/index.js /usr/local/bin/mergeclause \
 && ln -sf /opt/mergeclause/node_modules/mergeclause-mcp/dist/bin.js /usr/local/bin/mergeclause-mcp \
 && chmod -R a+rX /opt/mergeclause
USER mergeclause
WORKDIR /work
ENTRYPOINT ["mergeclause"]
