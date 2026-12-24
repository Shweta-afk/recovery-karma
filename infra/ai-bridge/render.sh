#!/usr/bin/env bash
# Writes the bridge's phone config from the two env files into the directory given (/etc/asterisk).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; OUT="${1:-/etc/asterisk}"
set -a
[[ -f /etc/samvadx-gateway.env ]] && source /etc/samvadx-gateway.env
source /etc/samvadx-ai-bridge.env
# The AI's lines (2026-12-22). Without AI_LINES, the one extension of the first version.
AI_LINES="${AI_LINES:-${AI_EXTENSION:-}}"
# Extra extensions for AI Productive Dial only (2026-12-22): signed in and in the first line's
# queue, never used for an ordinary AI call.
AI_PRODUCTIVE_LINES="${AI_PRODUCTIVE_LINES:-}"
AI_SIGNINS="$AI_LINES $AI_PRODUCTIVE_LINES"
AI_FIRST_LINE="${AI_LINES%% *}"
set +a
for v in PUBLIC_IP TUNNEL_IP PBX_IP PBX_PORT AI_LINES AI_BRIDGE_SECRET \
  SAMVADX_BRIDGE_URL VENDOR_SIP_IPS PUBLIC_SIP_PORT TUNNEL_SIP_PORT RTP_START RTP_END RING_SECONDS \
  MAX_CALL_SECONDS OWN_NUMBER_PREFIX; do
  [[ -n "${!v:-}" ]] || { echo "Set $v in /etc/samvadx-ai-bridge.env" >&2; exit 1; }
done
for l in $AI_SIGNINS; do
  [[ "$l" =~ ^[0-9]{3,6}$ ]] || { echo "AI_LINES: '$l' is not an extension" >&2; exit 1; }
  p="AI_EXTENSION_PASSWORD_$l"
  [[ -n "${!p:-${AI_EXTENSION_PASSWORD:-}}" ]] || { echo "Set $p in /etc/samvadx-ai-bridge.env" >&2; exit 1; }
done
VENDOR_MATCHES="$(for ip in $VENDOR_SIP_IPS; do echo "match = $ip"; done)"; export VENDOR_MATCHES
AI_LINES_DASHED="$(echo $AI_LINES | tr ' ' '-')"; export AI_LINES_DASHED
# Listening before the AI joins (2026-12-24): off unless asked for. "all", or test numbers only.
LISTEN_FIRST="${LISTEN_FIRST:-off}"
for n in $LISTEN_FIRST; do
  [[ "$n" =~ ^(all|off|[6-9][0-9]{9})$ ]] || { echo "LISTEN_FIRST: use off, all or 10-digit numbers" >&2; exit 1; }
done
LISTEN_FIRST_DASHED="$(echo $LISTEN_FIRST | tr ' ' '-')"; export LISTEN_FIRST_DASHED
mkdir -p "$OUT"
for f in "$HERE"/asterisk/*.conf; do
  python3 - "$f" "$OUT/$(basename "$f")" <<'PY'
import os, re, sys
text = open(sys.argv[1]).read()
# ";" starts a comment in Asterisk's files, so it must be escaped in a password.
esc = lambda v: v.replace(";", chr(92) + ";")
def registrations():
    out = []
    for line in os.environ["AI_SIGNINS"].split():
        password = os.environ.get(f"AI_EXTENSION_PASSWORD_{line}") or os.environ["AI_EXTENSION_PASSWORD"]
        out.append(f"""[skycrm-auth-{line}]
type = auth
auth_type = userpass
username = {line}
password = {esc(password)}

[skycrm-registration-{line}]
type = registration
transport = transport-tunnel
outbound_auth = skycrm-auth-{line}
server_uri = sip:{os.environ["PBX_IP"]}:{os.environ["PBX_PORT"]}
client_uri = sip:{line}@{os.environ["PBX_IP"]}:{os.environ["PBX_PORT"]}
contact_user = {line}
; SkyCRM grants 59 s whatever we ask for.
expiration = 60
retry_interval = 10
forbidden_retry_interval = 60
max_retries = 1000000
""")
    return "\n".join(out)
def value(m):
    return registrations() if m.group(1) == "REGISTRATIONS" else os.environ[m.group(1)]
open(sys.argv[2], "w").write(re.sub(r"__([A-Z_]+)__", value, text))
PY
done
