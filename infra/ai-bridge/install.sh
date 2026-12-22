#!/usr/bin/env bash
# Installs (or updates) the AI call bridge on the gateway server. Safe to re-run.
#   sudo ./install.sh          install / apply changed settings
#   sudo ./install.sh remove   stop it and close its firewall openings
# Never touches Kamailio, rtpengine, coturn, nginx or the IPsec tunnel: agents' calls keep working.
# Run it outside calling hours (after 20:00 IST) anyway.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
[[ $EUID -eq 0 ]] || { echo "Run with sudo." >&2; exit 1; }
[[ -f /etc/samvadx-ai-bridge.env ]] || { echo "Create /etc/samvadx-ai-bridge.env from bridge.env.example first." >&2; exit 1; }
[[ -f /etc/samvadx-gateway.env ]] && source /etc/samvadx-gateway.env
source /etc/samvadx-ai-bridge.env

rules() { # $1 = "allow" or "delete allow"
  for ip in $VENDOR_SIP_IPS; do
    ufw $1 from "$ip" to "$PUBLIC_IP" port "$PUBLIC_SIP_PORT" proto udp
  done
  # Call audio. The AI service doesn't publish its audio addresses, so any sender may reach these
  # ports, but each port only listens during a call and locks on to the first sender (strictrtp).
  ufw $1 "$RTP_START:$RTP_END/udp"
  ufw $1 from "$PBX_IP" to "$TUNNEL_IP" port "$TUNNEL_SIP_PORT" proto udp
}

if [[ "${1:-}" == remove ]]; then
  systemctl disable --now asterisk
  rules "delete allow"
  echo "Bridge stopped. 'apt-get purge asterisk' removes it completely."
  exit 0
fi

ip -4 -o addr | grep -q " $PUBLIC_IP/" || { echo "$PUBLIC_IP is not on this server." >&2; exit 1; }
ip -4 -o addr | grep -q " $TUNNEL_IP/" || { echo "The SkyCRM tunnel address $TUNNEL_IP is missing." >&2; exit 1; }
if ! systemctl is-active -q asterisk; then
  # Nothing else may already hold the bridge's ports.
  ss -Hlun | awk '{print $4}' | grep -E ":($PUBLIC_SIP_PORT|$TUNNEL_SIP_PORT)$" && { echo "Those SIP ports are in use." >&2; exit 1; }
  # The package starts itself with default settings (and port 5060, which is Kamailio's): hold it.
  systemctl mask asterisk
  trap 'systemctl unmask asterisk' EXIT
  apt-get update -q
  # needrestart would restart kamailio/coturn after an install and cut agents' calls: suspended.
  # --no-upgrade / --no-remove: never change a package the phone gateway already uses.
  NEEDRESTART_SUSPEND=1 NEEDRESTART_MODE=l DEBIAN_FRONTEND=noninteractive \
    apt-get install -y -q --no-install-recommends --no-upgrade --no-remove asterisk curl python3
fi

install -m 755 "$HERE/samvadx-ai-dial" /usr/local/sbin/samvadx-ai-dial
install -m 755 "$HERE/samvadx-ai-audio" /usr/local/sbin/samvadx-ai-audio
# Live sound of the call going on: in memory only, and samvadx-ai-audio deletes it as the call ends.
echo 'd /run/samvadx-ai 0750 asterisk asterisk' > /etc/tmpfiles.d/samvadx-ai.conf
systemd-tmpfiles --create /etc/tmpfiles.d/samvadx-ai.conf
chown root:asterisk /etc/samvadx-ai-bridge.env; chmod 640 /etc/samvadx-ai-bridge.env
(umask 027; "$HERE/render.sh" /etc/asterisk)
chown -R root:asterisk /etc/asterisk; chmod -R g+rX,o-rwx /etc/asterisk
# Agents' calls come first if the server is ever short of memory or CPU.
install -d /etc/systemd/system/asterisk.service.d
cat > /etc/systemd/system/asterisk.service.d/samvadx.conf <<EOF
[Unit]
After=samvadx-tunnel-ip.service strongswan.service
[Service]
# Tell SamvadX we started: calls held before are over and their lines are free (in the background).
ExecStartPost=-/bin/sh -c '/usr/local/sbin/samvadx-ai-dial restarted >/dev/null 2>&1 &'
MemoryMax=400M
CPUWeight=50
OOMScoreAdjust=500
EOF
rules allow
systemctl unmask asterisk; trap - EXIT
systemctl daemon-reload
systemctl enable asterisk
systemctl restart asterisk
sleep 12
echo "== Listening (expect only $PUBLIC_IP:$PUBLIC_SIP_PORT and $TUNNEL_IP:$TUNNEL_SIP_PORT)"
ss -lunp | grep asterisk || true
ok=1
for l in ${AI_LINES:-$AI_EXTENSION}; do
  if asterisk -rx "pjsip show registrations" | grep -E "^ *skycrm-registration-$l/" | grep -q "Registered"; then
    echo "SkyCRM extension $l registered: OK"
  else echo "SkyCRM extension $l NOT registered: see /var/log/asterisk/messages" >&2; ok=0; fi
done
[[ $ok == 1 ]] || exit 1
