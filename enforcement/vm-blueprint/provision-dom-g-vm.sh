#!/usr/bin/env bash
# DOM-G Ubuntu 24.04 Build VM Provisioner (<BUILD_VM>)
# Usage (as root inside a fresh Ubuntu 24.04 LTS VM):
#   sudo bash provision-dom-g-vm.sh --user appbuilder --node 24.13.1 --agent-login example-agent --chrome
#   sudo bash provision-dom-g-vm.sh --user appbuilder --node 24.13.1 --agent-login example-agent --chrome --rootless-docker
# Stage dir /tmp/domg-stage must contain:
#   admin_settings.template.json, seat_guard.py, root-hooks.json
set -euo pipefail

BUILD_USER=""
NODE_VER=""
AGENT_LOGIN="example-agent"
AGENT_EMAIL=""
INSTALL_CHROME=0
INSTALL_ROOTLESS_DOCKER=0
STAGE_DIR="/tmp/domg-stage"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --user) BUILD_USER="$2"; shift 2 ;;
    --node) NODE_VER="$2"; shift 2 ;;
    --agent-login) AGENT_LOGIN="$2"; shift 2 ;;
    --agent-email) AGENT_EMAIL="$2"; shift 2 ;;
    --chrome) INSTALL_CHROME=1; shift ;;
    --rootless-docker) INSTALL_ROOTLESS_DOCKER=1; shift ;;
    --stage) STAGE_DIR="$2"; shift 2 ;;
    *) echo "Unknown arg: $1" >&2; exit 1 ;;
  esac
done

if [[ -z "$BUILD_USER" || -z "$NODE_VER" ]]; then
  echo "Usage: $0 --user <builduser> --node <X.Y.Z> [--agent-login <agent-github-login>] [--agent-email <email>] [--chrome] [--rootless-docker]" >&2
  exit 1
fi

if [[ -z "$AGENT_EMAIL" ]]; then
  AGENT_EMAIL="${AGENT_LOGIN}@users.noreply.github.com"
fi

for req in admin_settings.template.json seat_guard.py root-hooks.json; do
  if [[ ! -f "$STAGE_DIR/$req" ]]; then
    echo "Missing required staged file: $STAGE_DIR/$req" >&2
    exit 1
  fi
done

echo "=== [1/10] System update & core packages ==="
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get upgrade -y -qq
apt-get install -y -qq \
  bubblewrap python3 git curl nftables squid ca-certificates gnupg jq xz-utils e2fsprogs \
  uidmap dbus-user-session slirp4netns

echo "=== [2/10] Dirty Wrap (CVE-2026-145930) kernel tls module mitigation ==="
printf '%s\n' 'blacklist tls' 'install tls /bin/true' > /etc/modprobe.d/dirtywrap.conf
chmod 644 /etc/modprobe.d/dirtywrap.conf

echo "=== [3/10] GitHub CLI (gh) official apt repo ==="
if ! command -v gh >/dev/null 2>&1; then
  install -d -m 755 /etc/apt/keyrings
  curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli-archive-keyring.gpg
  chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
    > /etc/apt/sources.list.d/github-cli.list
  apt-get update -qq
  apt-get install -y -qq gh
fi
echo "GH_VER=$(gh --version | head -n 1)"

echo "=== [4/10] Optional Google Chrome stable (Playwright channel: chrome) ==="
if [[ "$INSTALL_CHROME" -eq 1 ]] && [[ ! -x /opt/google/chrome/chrome ]]; then
  curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor -o /etc/apt/keyrings/google-chrome.gpg
  chmod go+r /etc/apt/keyrings/google-chrome.gpg
  echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main" \
    > /etc/apt/sources.list.d/google-chrome.list
  apt-get update -qq
  apt-get install -y -qq google-chrome-stable
  echo "CHROME_VER=$(/opt/google/chrome/chrome --version)"
fi

echo "=== [5/10] Dedicated unprivileged build user + immutable dotfiles ==="
if ! id -u "$BUILD_USER" >/dev/null 2>&1; then
  useradd -m -s /bin/bash "$BUILD_USER"
fi
deluser "$BUILD_USER" sudo 2>/dev/null || true

# Pre-create ~/.config (+ chrome Crashpad dir) owned by build user so ~/.config is never root:root
install -d -m 700 -o "$BUILD_USER" -g "$BUILD_USER" "/home/$BUILD_USER/.config"
if [[ "$INSTALL_CHROME" -eq 1 ]]; then
  install -d -m 700 -o "$BUILD_USER" -g "$BUILD_USER" "/home/$BUILD_USER/.config/google-chrome"
fi

# Unlock dotfiles if re-running
for f in .bashrc .profile .bash_profile .bash_login .bash_logout .gitconfig .inputrc; do
  if [[ -f "/home/$BUILD_USER/$f" ]]; then
    chattr -i "/home/$BUILD_USER/$f" 2>/dev/null || true
  fi
done

{
  echo '# DOM-G minimal bashrc'
  echo 'export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
  echo 'export HTTP_PROXY=http://127.0.0.1:8888'
  echo 'export HTTPS_PROXY=http://127.0.0.1:8888'
  echo 'export http_proxy=http://127.0.0.1:8888'
  echo 'export https_proxy=http://127.0.0.1:8888'
  echo 'export NO_PROXY=localhost,127.0.0.1'
  echo 'export no_proxy=localhost,127.0.0.1'
  if [[ "$INSTALL_ROOTLESS_DOCKER" -eq 1 ]]; then
    echo 'export XDG_RUNTIME_DIR="/run/user/$(id -u)"'
    echo 'export DOCKER_HOST="unix:///run/user/$(id -u)/docker.sock"'
  fi
} > "/home/$BUILD_USER/.bashrc"

{
  echo '# DOM-G minimal profile'
  echo 'export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
  echo 'export HTTP_PROXY=http://127.0.0.1:8888'
  echo 'export HTTPS_PROXY=http://127.0.0.1:8888'
  echo 'export http_proxy=http://127.0.0.1:8888'
  echo 'export https_proxy=http://127.0.0.1:8888'
  echo 'export NO_PROXY=localhost,127.0.0.1'
  echo 'export no_proxy=localhost,127.0.0.1'
  if [[ "$INSTALL_ROOTLESS_DOCKER" -eq 1 ]]; then
    echo 'export XDG_RUNTIME_DIR="/run/user/$(id -u)"'
    echo 'export DOCKER_HOST="unix:///run/user/$(id -u)/docker.sock"'
  fi
} > "/home/$BUILD_USER/.profile"
for f in .bash_profile .bash_login .bash_logout .inputrc; do
  printf '%s\n' "# DOM-G locked empty $f" > "/home/$BUILD_USER/$f"
done

printf '%s\n' \
  '[user]' \
  "  name = ${AGENT_LOGIN}" \
  "  email = ${AGENT_EMAIL}" \
  '[credential "https://github.com"]' \
  '  helper = !/usr/bin/gh auth git-credential' \
  > "/home/$BUILD_USER/.gitconfig"

for f in .bashrc .profile .bash_profile .bash_login .bash_logout .gitconfig .inputrc; do
  chown root:root "/home/$BUILD_USER/$f"
  chmod 644 "/home/$BUILD_USER/$f"
  chattr +i "/home/$BUILD_USER/$f"
done

echo "=== [6/10] System-installed Node $NODE_VER at /usr/bin/node (SHA-256 verified, NO ~/.nvm) ==="
if [[ ! -x /usr/bin/node ]] || [[ "$(/usr/bin/node --version 2>/dev/null || true)" != "v${NODE_VER}" ]]; then
  TMPDIR_NODE=$(mktemp -d)
  cd "$TMPDIR_NODE"
  TARBALL="node-v${NODE_VER}-linux-x64.tar.xz"
  curl -fsSLO "https://nodejs.org/dist/v${NODE_VER}/${TARBALL}"
  curl -fsSLO "https://nodejs.org/dist/v${NODE_VER}/SHASUMS256.txt"
  grep " ${TARBALL}\$" SHASUMS256.txt | sha256sum -c -
  install -d -m 755 -o root -g root /usr/local/lib/nodejs
  tar -xJf "$TARBALL" -C /usr/local/lib/nodejs
  chown -R root:root "/usr/local/lib/nodejs/node-v${NODE_VER}-linux-x64"
  ln -sf "/usr/local/lib/nodejs/node-v${NODE_VER}-linux-x64/bin/node" /usr/bin/node
  ln -sf "/usr/local/lib/nodejs/node-v${NODE_VER}-linux-x64/bin/npm" /usr/bin/npm
  ln -sf "/usr/local/lib/nodejs/node-v${NODE_VER}-linux-x64/bin/npx" /usr/bin/npx
  cd /
  rm -rf "$TMPDIR_NODE"
fi
echo "NODE_PATH=$(which node) NODE_VER=$(/usr/bin/node --version)"

echo "=== [7/10] System-wide Antigravity CLI (/usr/local/bin/agy) + Scoped AppArmor userns ==="
if [[ ! -x /usr/local/bin/agy ]]; then
  curl -fsSL https://antigravity.google/cli/install.sh | bash
  AGY_SRC=$(command -v agy || find /root -name agy -type f 2>/dev/null | head -n 1)
  if [[ "$AGY_SRC" != "/usr/local/bin/agy" ]]; then
    install -m 755 -o root -g root "$AGY_SRC" /usr/local/bin/agy
  fi
fi
echo "AGY_PATH=$(which agy) AGY_VER=$(/usr/local/bin/agy --version)"

cat <<'EOF' > /etc/apparmor.d/dom-g-bwrap
abi <abi/4.0>,
include <tunables/global>

profile dom-g-bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
}
EOF
cat <<'EOF' > /etc/apparmor.d/dom-g-agy
abi <abi/4.0>,
include <tunables/global>

profile dom-g-agy /usr/local/bin/agy flags=(unconfined) {
  userns,
}
EOF
apparmor_parser -r /etc/apparmor.d/dom-g-bwrap
apparmor_parser -r /etc/apparmor.d/dom-g-agy
sysctl kernel.apparmor_restrict_unprivileged_userns

echo "=== [8/10] Narrowed Squid allowlist (127.0.0.1:8888, ZERO Google wildcards) + nftables ==="
cat <<'EOF' > /etc/squid/squid.conf
http_port 127.0.0.1:8888
pid_filename /run/squid.pid
access_log stdio:/var/log/squid/access.log squid
cache_log /var/log/squid/cache.log
cache deny all

acl SSL_ports port 443
acl Safe_ports port 443
acl CONNECT method CONNECT
acl localnet src 127.0.0.1/32

# Explicit host allowlist (ZERO Google wildcards)
acl allowed_domains dstdomain \
  oauth2.googleapis.com \
  daily-cloudcode-pa.googleapis.com \
  aicode.googleapis.com \
  businessaicode.googleapis.com \
  www.googleapis.com \
  github.com \
  api.github.com \
  codeload.github.com \
  uploads.github.com \
  objects.githubusercontent.com \
  raw.githubusercontent.com \
  registry.npmjs.org \
  nodejs.org

http_access deny !Safe_ports
http_access deny CONNECT !SSL_ports
http_access allow localnet allowed_domains
http_access deny all
EOF
squid -k parse
systemctl enable --now squid
systemctl restart squid

BUILD_UID=$(id -u "$BUILD_USER")
cat <<EOF > /etc/nftables.conf
#!/usr/sbin/nft -f
flush ruleset

table inet dom_g_egress {
  chain output {
    type filter hook output priority 0; policy accept;
    ct state established,related accept
    meta skuid $BUILD_UID ip daddr { 127.0.0.53, 127.0.0.54 } drop
    meta skuid $BUILD_UID udp dport 53 drop
    meta skuid $BUILD_UID tcp dport 53 drop
    meta skuid $BUILD_UID oifname "lo" accept
    meta skuid $BUILD_UID drop
  }
}
EOF
nft -f /etc/nftables.conf
systemctl enable nftables

cat <<EOF > /etc/profile.d/dom-g-proxy.sh
if [ "\$(id -un)" = "$BUILD_USER" ]; then
  export HTTP_PROXY=http://127.0.0.1:8888
  export HTTPS_PROXY=http://127.0.0.1:8888
  export http_proxy=http://127.0.0.1:8888
  export https_proxy=http://127.0.0.1:8888
  export NO_PROXY=localhost,127.0.0.1
  export no_proxy=localhost,127.0.0.1
fi
EOF
chmod 644 /etc/profile.d/dom-g-proxy.sh

echo "=== [9/10] Root-owned /etc/antigravity/admin_settings.json + seat_guard.py ==="
install -d -m 755 -o root -g root /etc/antigravity /usr/local/lib/dom-g /var/log/dom-g
install -m 644 -o root -g root "$STAGE_DIR/admin_settings.template.json" /etc/antigravity/admin_settings.json
install -m 755 -o root -g root "$STAGE_DIR/seat_guard.py" /usr/local/lib/dom-g/seat_guard.py
touch /var/log/dom-g/seat-guard.jsonl
chown "root:${BUILD_USER}" /var/log/dom-g/seat-guard.jsonl
chmod 660 /var/log/dom-g/seat-guard.jsonl
chattr +a /var/log/dom-g/seat-guard.jsonl

echo "=== [10/10] Optional Docker Engine (system service disabled; rootless ready for $BUILD_USER) ==="
if [[ "$INSTALL_ROOTLESS_DOCKER" -eq 1 ]] && ! command -v dockerd-rootless-setuptool.sh >/dev/null 2>&1; then
  install -d -m 755 /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  chmod go+r /etc/apt/keyrings/docker.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-ce-rootless-extras
  systemctl disable --now docker.service docker.socket || true
  loginctl enable-linger "$BUILD_USER" || true
fi

echo "=== STAGE 1 COMPLETE FOR $BUILD_USER ==="
echo "Next steps:"
echo "  1. Authenticate agy:  sudo -u $BUILD_USER -i agy login --no-browser"
echo "  2. Authenticate gh:   sudo -u $BUILD_USER -i gh auth login (${AGENT_LOGIN} per-repo fine-grained PAT)"
echo "  3. Lock ~/.gemini:    sudo bash $STAGE_DIR/lock-gemini-hooks.sh $BUILD_USER"
