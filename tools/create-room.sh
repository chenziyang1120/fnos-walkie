#!/usr/bin/env bash
# 管理员建房脚本 —— 前端已移除建房入口，频道统一由管理员在此创建。
#
# 用法：
#   ADMIN_PIN=你的管理员口令 bash tools/create-room.sh "频道名" "频道口令"
#   BASE=http://127.0.0.1:28088 ADMIN_PIN=xxx bash tools/create-room.sh "施工队" "Walkie-2026"
#
# 服务端必须设置 ADMIN_PIN 环境变量，否则 /api/rooms 会返回 403。

set -euo pipefail

BASE="${BASE:-http://127.0.0.1:28088}"
NAME="${1:-}"
PIN="${2:-}"

if [ -z "$NAME" ]; then
  echo "用法: ADMIN_PIN=xxx bash tools/create-room.sh \"频道名\" \"频道口令\"" >&2
  exit 1
fi

if [ -z "${ADMIN_PIN:-}" ]; then
  echo "缺少 ADMIN_PIN 环境变量（服务端配置的管理员口令）" >&2
  exit 1
fi

json_escape() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }

resp=$(curl -sS -X POST "$BASE/api/rooms" \
  -H 'Content-Type: application/json' \
  --data "{\"name\":\"$(json_escape "$NAME")\",\"pin\":\"$(json_escape "$PIN")\",\"adminPin\":\"$(json_escape "$ADMIN_PIN")\"}")

echo "$resp"

echo
case "$resp" in
  *'"ok":true'*)
    echo "✓ 频道已创建。上面的 ownerKey 只在本次返回，请立即保存 —— 用于改口令、删除频道。"
    ;;
  *)
    echo "✗ 创建失败，请对照上面的 error 字段排查。" >&2
    exit 1
    ;;
esac
