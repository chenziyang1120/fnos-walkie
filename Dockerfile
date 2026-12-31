# 飞牛OS 对讲机服务端镜像
#
# 基础镜像与 npm 源都做成构建参数：国内环境常遇到镜像加速器拉不到 node:20-alpine
# （报 401 Unauthorized），此时指定一个可达的镜像地址即可：
#   docker compose build --build-arg BASE_IMAGE=docker.m.daocloud.io/library/node:20-alpine
ARG BASE_IMAGE=node:20-alpine
ARG NPM_REGISTRY=https://registry.npmmirror.com

FROM ${BASE_IMAGE}

LABEL org.opencontainers.image.title="fnos-walkie" \
      org.opencontainers.image.description="飞牛OS 对讲机服务端（WebSocket + PTT 语音转发）"

WORKDIR /app
ENV NODE_ENV=production \
    PORT=28088 \
    HOST=0.0.0.0 \
    DATA_DIR=/data

# 依赖只有 ws，分层缓存
COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund --registry=${NPM_REGISTRY} && npm cache clean --force

COPY server ./server
COPY public ./public
COPY package.json ./

RUN mkdir -p /data /certs && chown -R node:node /data
USER node

VOLUME ["/data"]
EXPOSE 28088

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||28088)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/index.js"]
