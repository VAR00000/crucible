#!/usr/bin/env bash
# Installs the browsers that the tests drive, and the system packages they need, on a Linux runner.
# `playwright-core install --with-deps` does the same, but waits for a slow package mirror as long as that takes, which was up to
# 21 minutes. So the download comes first, with a limit: then another mirror finishes it. What was downloaded stays, and nothing
# stops the installation itself.
set -euo pipefail
browsers=(chromium webkit)
limit="${CRUCIBLE_PACKAGE_DOWNLOAD_LIMIT:-90}"
mirrors="${CRUCIBLE_APT_MIRRORS:-/etc/apt/apt-mirrors.txt}"

# Prints the packages that are not installed yet, and fails when it cannot tell.
missing() {
  local output
  output=$(npx --no-install playwright-core install-deps --dry-run "${browsers[@]}" 2>&1) || true
  case "$output" in
    *'All system dependencies are installed.'*) ;;
    *'Missing system dependencies ('*) sed -n 's/^  \([a-z0-9][a-z0-9.+:-]*\)$/\1/p' <<< "$output" ;;
    *) echo "$output" >&2; return 1 ;;
  esac
}
other_mirror() { if [ -f "$mirrors" ]; then sudo sed -i '/azure/d' "$mirrors"; fi; }

npx --no-install playwright-core install "${browsers[@]}"
sudo timeout "$limit" apt-get update || { echo 'The package lists took too long or failed. Trying another mirror.'; other_mirror; sudo apt-get update; }
list=$(missing)
if [ -n "$list" ]; then
  mapfile -t packages <<< "$list"
  install=(apt-get install -y --no-install-recommends)
  if ! sudo timeout "$limit" "${install[@]}" --download-only "${packages[@]}"; then
    echo 'The package download took too long or failed. Another mirror finishes it.'
    other_mirror
  fi
  sudo "${install[@]}" "${packages[@]}"
fi
list=$(missing)
if [ -n "$list" ]; then echo "Still missing: $list" >&2; exit 1; fi
