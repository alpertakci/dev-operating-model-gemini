#!/usr/bin/env bash
# Stage 2 lock script: run AFTER `agy login --no-browser` completes for <builduser>
# Usage: sudo bash lock-gemini-hooks.sh <builduser> [stage_dir]
set -euo pipefail

BUILD_USER="${1:-}"
STAGE_DIR="${2:-/tmp/domg-stage}"

if [[ -z "$BUILD_USER" ]]; then
  echo "Usage: $0 <builduser> [stage_dir]" >&2
  exit 1
fi

chattr -i "/home/$BUILD_USER/.gemini" "/home/$BUILD_USER/.gemini/config" "/home/$BUILD_USER/.gemini/config/hooks.json" 2>/dev/null || true

install -d -m 755 -o root -g root "/home/$BUILD_USER/.gemini" "/home/$BUILD_USER/.gemini/config"
chown root:root "/home/$BUILD_USER/.gemini" "/home/$BUILD_USER/.gemini/config"
chmod 755 "/home/$BUILD_USER/.gemini" "/home/$BUILD_USER/.gemini/config"

install -d -m 755 -o "$BUILD_USER" -g "$BUILD_USER" \
  "/home/$BUILD_USER/.gemini/antigravity" \
  "/home/$BUILD_USER/.gemini/antigravity/brain" \
  "/home/$BUILD_USER/.gemini/antigravity/conversations" \
  "/home/$BUILD_USER/.gemini/antigravity/cache" \
  "/home/$BUILD_USER/.gemini/antigravity/logs" \
  "/home/$BUILD_USER/.gemini/antigravity-cli" \
  "/home/$BUILD_USER/.gemini/antigravity-cli/brain" \
  "/home/$BUILD_USER/.gemini/antigravity-cli/conversations" \
  "/home/$BUILD_USER/.gemini/antigravity-cli/cache" \
  "/home/$BUILD_USER/.gemini/antigravity-cli/logs" \
  "/home/$BUILD_USER/.gemini/config/projects"

install -m 644 -o root -g root "$STAGE_DIR/root-hooks.json" "/home/$BUILD_USER/.gemini/config/hooks.json"
chattr +i "/home/$BUILD_USER/.gemini/config/hooks.json"
chattr +i "/home/$BUILD_USER/.gemini/config"
chattr +i "/home/$BUILD_USER/.gemini"

lsattr -d "/home/$BUILD_USER/.gemini" "/home/$BUILD_USER/.gemini/config"
lsattr "/home/$BUILD_USER/.gemini/config/hooks.json"
echo "GEMINI_HOOKS_LOCKED_OK ($BUILD_USER)"
