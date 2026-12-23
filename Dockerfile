# One image: TigerMilk server + UI, git, and the official claude and codex CLIs.
# build-essential and python3 are for the projects agents work on; add more with your own `FROM tigermilk` image.
# The CLIs log in inside the container (their state lives in /data/home); TigerMilk never reads their tokens.

FROM node:26-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --ignore-scripts
COPY . .
# optional: the Agent SDK brings a claude of its own (300 MB); TigerMilk runs the installed one.
RUN npx vite build web && npm prune --omit=dev --omit=optional --ignore-scripts

FROM node:26-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates openssh-client \
    curl jq ripgrep build-essential python3 python3-pip python3-venv \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g @anthropic-ai/claude-code @openai/codex \
  && git config --system safe.directory '*'
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/web/dist ./web/dist
COPY package.json ./
COPY server ./server
COPY shared ./shared
# TIGERMILK_SETUP: locked until the setup code is entered (or TIGERMILK_PASSWORD is given).
# The commit this image is built from, to notice newer ones. Last, because it changes with every build.
ARG TIGERMILK_VERSION=
ENV TIGERMILK_VERSION=$TIGERMILK_VERSION TIGERMILK_INSTALL=docker
ENV TIGERMILK_SETUP=1 HOST=0.0.0.0 PORT=4317 TIGERMILK_DATA_DIR=/data HOME=/data/home NODE_ENV=production
RUN mkdir -p /data/home /repos && chown -R node:node /data /repos
USER node
VOLUME ["/data"]
EXPOSE 4317
HEALTHCHECK --interval=30s --start-period=60s --start-interval=1s CMD curl -fsS http://127.0.0.1:4317/api/auth >/dev/null || exit 1
CMD ["node", "server/main.ts"]
