#!/usr/bin/env bash
# Run on the Mac, from anywhere: copies this folder to the gateway server, writes its settings and
# installs the bridge. Asks for the 8612 phone password (typed here, never shown or kept locally).
# The shared secret comes from the project's .env.local.
# With --update first: only the program files are sent; the server keeps its settings, nothing is asked.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
UPDATE=""; [[ "${1:-}" == "--update" ]] && { UPDATE=1; shift; }
SERVER="${1:-root@168.144.28.194}"
KEY="$HOME/.ssh/samvadx-gateway"
ssh() { command ssh -i "$KEY" -o IdentitiesOnly=yes "$@"; }
if [[ -z "$UPDATE" ]]; then
SECRET="$(grep -E '^AI_BRIDGE_SECRET=' "$HERE/../../.env.local" | cut -d= -f2-)"
[[ ${#SECRET} -ge 32 ]] || { echo "AI_BRIDGE_SECRET is missing in .env.local" >&2; exit 1; }
read -r -s -p "SIP password of extension 8612: " PASS; echo
[[ -n "$PASS" ]] || { echo "No password typed." >&2; exit 1; }
[[ "$PASS" != *"'"* ]] || { echo "A password with a ' in it must be set by hand (README)." >&2; exit 1; }
fi
echo "== Server memory and running services"
ssh "$SERVER" 'free -m | head -2; uptime; systemctl is-active kamailio coturn nginx || true'
tar -C "$HERE" --no-xattrs -czf - . | ssh "$SERVER" 'mkdir -p /opt/samvadx-ai-bridge && tar --no-same-owner -C /opt/samvadx-ai-bridge -xzf -'
if [[ -z "$UPDATE" ]]; then
# Through stdin, so the secrets are never on a command line.
{
  grep -vE '^(AI_EXTENSION_PASSWORD|AI_BRIDGE_SECRET)=' "$HERE/bridge.env.example"
  printf "AI_EXTENSION_PASSWORD='%s'\nAI_BRIDGE_SECRET=%s\n" "$PASS" "$SECRET"
} | ssh "$SERVER" 'umask 077; cat > /etc/samvadx-ai-bridge.env'
else
  ssh "$SERVER" 'test -s /etc/samvadx-ai-bridge.env' || { echo "The server has no settings yet: run without --update." >&2; exit 1; }
fi
ssh "$SERVER" '/opt/samvadx-ai-bridge/install.sh; r=$?; echo "== Agents phone services"; systemctl is-active kamailio coturn nginx; free -m | head -2; exit $r'
