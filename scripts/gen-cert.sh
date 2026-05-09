#!/usr/bin/env bash
# Generate a self-signed cert valid for localhost AND the Mac's primary LAN IP.
# Usage: bash scripts/gen-cert.sh
set -euo pipefail

CERT_DIR="$(cd "$(dirname "$0")/.." && pwd)/certs"
mkdir -p "$CERT_DIR"

LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo "")"
if [ -z "$LAN_IP" ]; then
  LAN_IP="127.0.0.1"
  echo "Warning: could not detect LAN IP, falling back to 127.0.0.1"
else
  echo "Detected LAN IP: $LAN_IP"
fi

CONF="$CERT_DIR/openssl.cnf"
cat > "$CONF" <<EOF
[req]
distinguished_name = req_distinguished_name
x509_extensions    = v3_req
prompt             = no

[req_distinguished_name]
CN = DroneListen

[v3_req]
subjectAltName = @alt_names
keyUsage       = digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth

[alt_names]
DNS.1 = localhost
IP.1  = 127.0.0.1
IP.2  = $LAN_IP
EOF

openssl req -x509 -nodes -newkey rsa:2048 -days 365 \
  -keyout "$CERT_DIR/key.pem" \
  -out    "$CERT_DIR/cert.pem" \
  -config "$CONF" >/dev/null 2>&1

echo "Wrote $CERT_DIR/cert.pem and $CERT_DIR/key.pem"
echo "Server will be reachable at https://$LAN_IP:3000 once started."
