#!/usr/bin/env bash
# Writes the bridge's phone config from the two env files into the directory given (/etc/asterisk).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; OUT="${1:-/etc/asterisk}"
set -a
[[ -f /etc/samvadx-gateway.env ]] && source /etc/samvadx-gateway.env
source /etc/samvadx-ai-bridge.env
set +a
for v in PUBLIC_IP TUNNEL_IP PBX_IP PBX_PORT AI_EXTENSION AI_EXTENSION_PASSWORD AI_BRIDGE_SECRET \
  SAMVADX_BRIDGE_URL VENDOR_SIP_IPS PUBLIC_SIP_PORT TUNNEL_SIP_PORT RTP_START RTP_END RING_SECONDS \
  MAX_CALL_SECONDS OWN_NUMBER_PREFIX; do
  [[ -n "${!v:-}" ]] || { echo "Set $v in /etc/samvadx-ai-bridge.env" >&2; exit 1; }
done
VENDOR_MATCHES="$(for ip in $VENDOR_SIP_IPS; do echo "match = $ip"; done)"; export VENDOR_MATCHES
mkdir -p "$OUT"
for f in "$HERE"/asterisk/*.conf; do
  # ";" starts a comment in Asterisk's files, so it must be escaped in the password.
  python3 - "$f" "$OUT/$(basename "$f")" <<'PY'
import os, re, sys
text = open(sys.argv[1]).read()
def value(m):
    v = os.environ[m.group(1)]
    return v.replace(";", chr(92) + ";") if m.group(1) == "AI_EXTENSION_PASSWORD" else v
open(sys.argv[2], "w").write(re.sub(r"__([A-Z_]+)__", value, text))
PY
done
