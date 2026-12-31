#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 不依赖 Docker 的部署方式（Docker Hub 拉不到镜像时的兜底）
#
#   bash deploy/run-node.sh
#   PORT=28088 bash deploy/run-node.sh
#
# Node 与依赖都放在项目目录内（runtime/ 与 node_modules/），不污染系统。
# ---------------------------------------------------------------------------
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$DIR"

NODE_VER="${NODE_VER:-20.11.1}"
PORT="${PORT:-28088}"
NPM_REGISTRY="${NPM_REGISTRY:-https://registry.npmmirror.com}"

ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64)  NODE_ARCH="linux-x64" ;;
  aarch64|arm64) NODE_ARCH="linux-arm64" ;;
  *) echo "不支持的架构：$ARCH"; exit 1 ;;
esac

# ---- 1. Node 运行时 ----
if [ ! -x "runtime/node/bin/node" ]; then
  echo "==> 下载 Node v$NODE_VER ($NODE_ARCH)"
  mkdir -p runtime
  URL="https://npmmirror.com/mirrors/node/v$NODE_VER/node-v$NODE_VER-$NODE_ARCH.tar.xz"
  curl -fL --retry 3 --connect-timeout 15 -o runtime/node.tar.xz "$URL"
  tar -xf runtime/node.tar.xz -C runtime
  mv "runtime/node-v$NODE_VER-$NODE_ARCH" runtime/node
  rm -f runtime/node.tar.xz
fi

export PATH="$DIR/runtime/node/bin:$PATH"
echo "==> Node $(node -v)"

# ---- 2. 依赖 ----
# 用 package.json 判断而不是目录：安装中断会留下空的 node_modules/ws，
# 只看目录会被骗过去，导致启动时报 Cannot find module 'ws'
if [ ! -f "node_modules/ws/package.json" ]; then
  echo "==> 安装依赖（$NPM_REGISTRY）"
  rm -rf node_modules
  if ! npm install --omit=dev --no-audit --no-fund --registry="$NPM_REGISTRY"; then
    echo ""
    echo "!! 依赖安装失败。请先用下面的命令手动装，看具体报错："
    echo "   export PATH=$DIR/runtime/node/bin:\$PATH"
    echo "   npm install --omit=dev --registry=$NPM_REGISTRY"
    exit 1
  fi
fi

# 启动前再确认一次，避免带着残缺依赖启动
if [ ! -f "node_modules/ws/package.json" ]; then
  echo "!! 依赖仍不完整（找不到 ws 模块），请删除 node_modules 后重试：" >&2
  echo "   rm -rf node_modules && bash deploy/run-node.sh" >&2
  exit 1
fi

echo "==> 启动服务，端口 $PORT，Ctrl+C 停止"
PORT="$PORT" exec node server/index.js
