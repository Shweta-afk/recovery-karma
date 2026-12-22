#!/usr/bin/env bash
# Run on the Mac, from anywhere: copies this folder to the gateway server, writes its settings and
# installs the bridge. Asks for the 8612 phone password (typed here, never shown or kept locally).
# The shared secret comes from the project's .env.local.
# With --update first: only the program files are sent; the server keeps its settings, nothing is asked.
# With --lines "8612 8625 8626 8627" first: also sets the AI's lines, asking the SIP password of each
# extension the server doesn't have yet (typed here, never shown or kept locally).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
UPDATE=""; [[ "${1:-}" == "--update" ]] && { UPDATE=1; shift; }
LINES=""
if [[ "${1:-}" == "--lines" ]]; then
  UPDATE=1; LINES="${2:-}"; shift 2
  for l in $LINES; do [[ "$l" =~ ^[0-9]{3,6}$ ]] || { echo "'$l' is not an extension." >&2; exit 1; }; done
  [[ -n "$LINES" ]] || { echo 'Usage: --lines "8612 8625 8626 8627"' >&2; exit 1; }
fi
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
if [[ -n "$LINES" ]]; then
  FIRST="$(ssh "$SERVER" 'grep -E "^AI_EXTENSION=" /etc/samvadx-ai-bridge.env | cut -d= -f2')"
  HAVE="$(ssh "$SERVER" 'grep -oE "^AI_EXTENSION_PASSWORD_[0-9]+" /etc/samvadx-ai-bridge.env | sed "s/.*_//"' || true)"
  ADD=""
  for l in $LINES; do
    [[ "$l" == "$FIRST" ]] && continue
    grep -qx "$l" <<<"$HAVE" && continue
    read -r -s -p "SIP password of extension $l: " P; echo
    [[ -n "$P" ]] || { echo "No password typed." >&2; exit 1; }
    [[ "$P" != *"'"* ]] || { echo "A password with a ' in it must be set by hand (README)." >&2; exit 1; }
    ADD+="AI_EXTENSION_PASSWORD_$l='$P'"$'\n'
  done
  # Through stdin, so the passwords are never on a command line.
  { printf 'AI_LINES="%s"\n' "$LINES"; printf '%s' "$ADD"; } |
    ssh "$SERVER" 'umask 077; f=/etc/samvadx-ai-bridge.env; grep -v "^AI_LINES=" $f > $f.new; cat >> $f.new; mv $f.new $f'
fi
ssh "$SERVER" '/opt/samvadx-ai-bridge/install.sh; r=$?; echo "== Agents phone services"; systemctl is-active kamailio coturn nginx; free -m | head -2; exit $r'
