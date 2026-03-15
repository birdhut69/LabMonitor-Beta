#!/usr/bin/env bash
# setup-lab-certs.sh
# Generates a local CA + server certificate signed by that CA for LabMonitor.
# Run this once on the lab server, then distribute the CA cert to lab machines.
#
# Usage:
#   bash scripts/setup-lab-certs.sh [--server-ip 192.168.1.10] [--days 3650]
#
# Output files (in ./certs/):
#   ca.key          - CA private key (keep secret, server only)
#   ca.crt          - CA certificate (distribute to all lab machines)
#   server.key      - Server private key
#   server.crt      - Server certificate (CA-signed)
#   install-ca.bat  - Windows Group Policy / manual CA install script
#   install-ca.sh   - Linux/macOS CA install script
#
# After running:
#   1. Set in backend/.env:
#      SSL_KEY_PATH=./certs/server.key
#      SSL_CERT_PATH=./certs/server.crt
#      FORCE_HTTPS=true
#   2. Deploy ca.crt to all lab machines (see install-ca.bat / install-ca.sh)

set -euo pipefail

DAYS=${DAYS:-3650}
CERTS_DIR="${CERTS_DIR:-./backend/certs}"
SERVER_IP=""
SERVER_HOSTNAME=$(hostname -f 2>/dev/null || hostname)

# Parse arguments
while [[ $# -gt 0 ]]; do
  case "$1" in
    --server-ip)   SERVER_IP="$2"; shift 2 ;;
    --days)        DAYS="$2"; shift 2 ;;
    --output-dir)  CERTS_DIR="$2"; shift 2 ;;
    *) echo "Unknown arg: $1"; exit 1 ;;
  esac
done

# Auto-detect server IP if not provided
if [[ -z "$SERVER_IP" ]]; then
  SERVER_IP=$(hostname -I 2>/dev/null | awk '{print $1}' || echo "127.0.0.1")
fi

mkdir -p "$CERTS_DIR"
echo "🔐 Generating LabMonitor Lab Certificates"
echo "   Server IP:       $SERVER_IP"
echo "   Server hostname: $SERVER_HOSTNAME"
echo "   Validity:        $DAYS days"
echo "   Output dir:      $CERTS_DIR"
echo ""

# ─── 1. Generate CA key + self-signed CA certificate ───────────────────────
echo "1/4 Generating CA key and certificate..."
openssl genrsa -out "$CERTS_DIR/ca.key" 4096 2>/dev/null
openssl req -new -x509 -days "$DAYS" \
  -key "$CERTS_DIR/ca.key" \
  -out "$CERTS_DIR/ca.crt" \
  -subj "/CN=LabMonitor Lab CA/O=LabMonitor/C=US" 2>/dev/null
echo "   ✅ CA certificate: $CERTS_DIR/ca.crt"

# ─── 2. Generate server key ──────────────────────────────────────────────────
echo "2/4 Generating server key..."
openssl genrsa -out "$CERTS_DIR/server.key" 2048 2>/dev/null

# ─── 3. Create CSR with SANs for IP + hostname ──────────────────────────────
echo "3/4 Creating CSR with Subject Alternative Names..."
cat > "$CERTS_DIR/server_ext.cnf" <<EOF
[req]
req_extensions = v3_req
distinguished_name = dn
prompt = no

[dn]
CN = $SERVER_HOSTNAME
O = LabMonitor
C = US

[v3_req]
subjectAltName = @alt_names
keyUsage = digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth

[alt_names]
IP.1 = $SERVER_IP
IP.2 = 127.0.0.1
DNS.1 = $SERVER_HOSTNAME
DNS.2 = localhost
EOF

openssl req -new \
  -key "$CERTS_DIR/server.key" \
  -out "$CERTS_DIR/server.csr" \
  -config "$CERTS_DIR/server_ext.cnf" 2>/dev/null

# ─── 4. Sign server certificate with the CA ──────────────────────────────────
echo "4/4 Signing server certificate with CA..."
openssl x509 -req \
  -days "$DAYS" \
  -in "$CERTS_DIR/server.csr" \
  -CA "$CERTS_DIR/ca.crt" \
  -CAkey "$CERTS_DIR/ca.key" \
  -CAcreateserial \
  -out "$CERTS_DIR/server.crt" \
  -extfile "$CERTS_DIR/server_ext.cnf" \
  -extensions v3_req 2>/dev/null

echo "   ✅ Server certificate: $CERTS_DIR/server.crt"

# Clean up CSR and config
rm -f "$CERTS_DIR/server.csr" "$CERTS_DIR/server_ext.cnf" "$CERTS_DIR/ca.srl"

# ─── Generate deployment scripts ─────────────────────────────────────────────
cat > "$CERTS_DIR/install-ca.bat" <<'WINSCRIPT'
@echo off
REM Install LabMonitor CA certificate on Windows lab machines
REM Run as Administrator or deploy via Group Policy

set "SCRIPT_DIR=%~dp0"
set "CA_CERT=%SCRIPT_DIR%ca.crt"

echo Installing LabMonitor Lab CA certificate...
certutil -addstore -f "ROOT" "%CA_CERT%"
if %errorlevel% equ 0 (
    echo SUCCESS: CA certificate installed. Chrome/Edge/IE will now trust LabMonitor HTTPS.
    echo NOTE: Firefox uses its own trust store - import ca.crt manually in Firefox Preferences ^> Privacy ^> Certificates.
) else (
    echo FAILED: Run this script as Administrator.
)
pause
WINSCRIPT

cat > "$CERTS_DIR/install-ca.sh" <<'SHSCRIPT'
#!/usr/bin/env bash
# Install LabMonitor CA certificate on Linux/macOS lab machines
set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CA_CERT="$SCRIPT_DIR/ca.crt"

if [[ "$(uname)" == "Darwin" ]]; then
    echo "Installing on macOS..."
    sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain "$CA_CERT"
    echo "✅ CA installed system-wide. Restart Chrome/Safari."
elif [[ -f /etc/debian_version ]]; then
    echo "Installing on Debian/Ubuntu..."
    sudo cp "$CA_CERT" /usr/local/share/ca-certificates/labmonitor-ca.crt
    sudo update-ca-certificates
    echo "✅ CA installed. Restart browsers."
elif [[ -f /etc/redhat-release ]]; then
    echo "Installing on RHEL/CentOS/Fedora..."
    sudo cp "$CA_CERT" /etc/pki/ca-trust/source/anchors/labmonitor-ca.crt
    sudo update-ca-trust extract
    echo "✅ CA installed. Restart browsers."
else
    echo "Unknown Linux distro. Copy ca.crt to your system CA store manually."
fi
SHSCRIPT
chmod +x "$CERTS_DIR/install-ca.sh"

echo ""
echo "══════════════════════════════════════════════════════"
echo "✅  Certificates generated successfully!"
echo ""
echo "Files:"
echo "  $CERTS_DIR/ca.crt      — CA cert (distribute to lab machines)"
echo "  $CERTS_DIR/server.key  — Server private key"
echo "  $CERTS_DIR/server.crt  — Server certificate"
echo ""
echo "Next steps:"
echo "  1. backend/certs/ is now populated — backend auto-uses these on next start"
echo "       (selfSignedCert.js detects ca.key + ca.crt and uses them automatically)"
echo ""
echo "  2. Deploy CA to lab machines:"
echo "       Windows: Run certs/install-ca.bat as Administrator"
echo "                or via Group Policy (Computer Config > Windows Settings > Security Settings > Public Key Policies > Trusted Root CAs)"
echo "       macOS/Linux: Run certs/install-ca.sh"
echo "══════════════════════════════════════════════════════"
