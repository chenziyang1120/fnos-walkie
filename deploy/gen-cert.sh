#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 生成局域网 HTTPS 证书（自建 CA + 服务器证书，含 IP SAN）
#
#   bash deploy/gen-cert.sh                  # 自动探测本机 IPv4 并写入 SAN
#   IPS="192.168.1.10 10.0.0.5" bash deploy/gen-cert.sh
#   DNS="nas.example.com" bash deploy/gen-cert.sh
#
# 产物： certs/ca.crt        需要安装到手机（"受信任的根证书"）
#        certs/server.crt    服务端证书
#        certs/server.key    服务端私钥
# ---------------------------------------------------------------------------
set -euo pipefail

OUT_DIR="${1:-certs}"
DAYS=3650
CN="${CN:-fnos-walkie}"

command -v openssl >/dev/null 2>&1 || { echo "缺少 openssl，请先安装：apt install openssl"; exit 1; }

detect_ips() {
  if command -v ip >/dev/null 2>&1; then
    ip -4 addr show scope global 2>/dev/null | awk '/inet /{sub(/\/.*/,"",$2); print $2}'
  elif command -v hostname >/dev/null 2>&1; then
    hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' || true
  fi
}

IPS_LIST="${IPS:-$(detect_ips)}"
DNS_LIST="${DNS:-}"

SAN="DNS:localhost,IP:127.0.0.1"
for ip in $IPS_LIST; do SAN="$SAN,IP:$ip"; done
for name in $DNS_LIST; do SAN="$SAN,DNS:$name"; done

mkdir -p "$OUT_DIR"
cd "$OUT_DIR"

echo "==> 生成 CA（有效期 ${DAYS} 天）"
openssl genrsa -out ca.key 2048 2>/dev/null
openssl req -x509 -new -nodes -key ca.key -sha256 -days "$DAYS" \
  -subj "/C=CN/O=fnOS Walkie/CN=${CN} Local CA" -out ca.crt

echo "==> 生成服务器密钥与 CSR"
openssl genrsa -out server.key 2048 2>/dev/null
openssl req -new -key server.key -subj "/C=CN/O=fnOS Walkie/CN=${CN}" -out server.csr

cat > san.cnf <<EOF
subjectAltName = ${SAN}
extendedKeyUsage = serverAuth
basicConstraints = CA:FALSE
keyUsage = digitalSignature, keyEncipherment
EOF

echo "==> 由 CA 签发服务器证书"
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial \
  -out server.crt -days "$DAYS" -sha256 -extfile san.cnf 2>/dev/null

rm -f server.csr san.cnf
chmod 600 ca.key server.key

echo
echo "完成，SAN = ${SAN}"
echo "  certs/server.crt  服务端证书"
echo "  certs/server.key  服务端私钥"
echo "  certs/ca.crt      ★ 把这个文件装到手机上并设为「受信任」，浏览器才不会拦截"
echo
echo "手机安装方式："
echo "  方案 A：把 ca.crt 发到手机，iOS 设置 → 已下载描述文件 → 安装 →"
echo "          通用 → 关于本机 → 证书信任设置 → 打开该根证书"
echo "  方案 B：Android 设置 → 安全 → 加密与凭据 → 安装证书 → CA 证书"
