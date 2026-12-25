#!/usr/bin/env bash
# Prepares a clean Ubuntu 24.04. Started by deploy/zqash.sh ... server, safe to run again.
set -euo pipefail
. /etc/os-release
[ "$ID" = ubuntu ] || { echo "Ubuntu is required, this is $ID"; exit 1; }
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q ca-certificates curl ufw fail2ban unattended-upgrades
command -v docker >/dev/null || apt-get install -y -q docker.io docker-compose-v2
# Caddy from the project repository: Ubuntu 24.04 ships the old 2.6, we tested on 2.11.
if ! command -v caddy >/dev/null; then
  apt-get install -y -q gnupg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt -o /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q
  apt-get install -y -q caddy
fi
docker compose version

ufw allow 22/tcp; ufw allow 80/tcp; ufw allow 443
ufw --force enable
# Login by key only.
printf 'PasswordAuthentication no\nPermitRootLogin prohibit-password\n' > /etc/ssh/sshd_config.d/10-zqash.conf
sshd -t && systemctl reload ssh

# Services run as uid 1000.
id -u zqash >/dev/null 2>&1 || useradd --uid 1000 --shell /usr/sbin/nologin --no-create-home zqash
[ "$(id -u zqash)" = 1000 ] || { echo "uid 1000 belongs to another user"; exit 1; }
cd /opt && install -d -m 755 zqash && cd zqash
install -d -m 755 etc data services panel web
install -d -m 711 keys
install -d -o 1000 -g 1000 -m 700 keys/relayer keys/filler keys/background keys/tickets keys/tiers keys/admin data/relay data/orders data/background data/tiers data/admin
install -d -o 1000 -g 1000 -m 755 data/feed data/settings data/status
echo "server is ready"
