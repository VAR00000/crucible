#!/bin/sh
# Prepares a fresh Linux container (such as a Claude Code cloud session) for
# Crucible development: Node 24, Git with --no-lazy-fetch, Herdr Core, the
# Playwright browsers, npm dependencies and the Temporal CLI test fixture.
#
#   sh scripts/cloud-dev-setup.sh
#   export PATH="$HOME/.cache/crucible/bin:$PATH"   # printed at the end
#
# Needs network access to nodejs.org, releases.herdr.dev, the npm registry,
# GitHub releases and the Playwright CDN. Safe to run again.
set -eu

repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cache=${CRUCIBLE_DEV_CACHE:-$HOME/.cache/crucible}
bin=$cache/bin
mkdir -p "$bin"
say() { printf 'cloud-dev-setup: %s\n' "$*"; }

# Node 24.12 or later.
node_ok() {
  command -v "$1" >/dev/null 2>&1 &&
    "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a===24&&b>=12?0:1)'
}
if node_ok node; then
  node=$(command -v node)
else
  version=v24.24.0
  case "$(uname -m)" in x86_64|amd64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) say "no Node build for $(uname -m)"; exit 1 ;; esac
  name=node-$version-linux-$arch
  if [ ! -x "$cache/$name/bin/node" ]; then
    say "installing Node $version"
    tmp=$(mktemp -d)
    curl -fsSL "https://nodejs.org/dist/$version/$name.tar.xz" -o "$tmp/$name.tar.xz"
    curl -fsSL "https://nodejs.org/dist/$version/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
    (cd "$tmp" && grep " $name.tar.xz\$" SHASUMS256.txt | sha256sum -c -)
    tar -xJf "$tmp/$name.tar.xz" -C "$cache"
    rm -rf "$tmp"
  fi
  for tool in node npm npx; do ln -sf "$cache/$name/bin/$tool" "$bin/$tool"; done
  node=$bin/node
fi
PATH=$bin:$PATH

# Git 2.44 added --no-lazy-fetch. On an older Git, a shim drops the flag. That
# is only safe because these clones are not partial clones, so nothing is
# lazily fetched anyway. One test that checks the flag itself still fails.
git_version=$(/usr/bin/env git --version | sed -n 's/^git version \([0-9]*\)\.\([0-9]*\).*/\1 \2/p')
set -- $git_version
if [ "$1" -lt 2 ] || { [ "$1" -eq 2 ] && [ "$2" -lt 44 ]; }; then
  real_git=$(command -v git)
  [ "$real_git" = "$bin/git" ] && real_git=/usr/bin/git
  say "Git $1.$2 lacks --no-lazy-fetch; installing a shim that drops it"
  cat > "$bin/git" <<EOF
#!/bin/sh
# Added by scripts/cloud-dev-setup.sh: Git $1.$2 lacks --no-lazy-fetch (Git 2.44+).
first=1
for a in "\$@"; do
  if [ \$first = 1 ]; then set --; first=0; fi
  [ "\$a" = "--no-lazy-fetch" ] || set -- "\$@" "\$a"
done
exec $real_git "\$@"
EOF
  chmod 755 "$bin/git"
fi

command -v cc >/dev/null 2>&1 || say "warning: no C compiler (cc); fixture builds will skip"

# Herdr Core, at the version upstream.json pins (the install script honours HC_VERSION).
if [ ! -x "$HOME/.local/bin/herdr-core" ]; then
  core=$(node -p "require('$repo/upstream.json').herdrCore.version")
  say "installing Herdr Core $core"
  curl -fsSL https://releases.herdr.dev/core/install.sh | HC_VERSION="$core" sh
fi

cd "$repo"
say "installing npm dependencies"
npm ci --no-audit --no-fund
say "installing Playwright Chromium and WebKit"
npx --no-install playwright-core install chromium webkit
npx --no-install playwright-core install-deps webkit || say "WebKit needs system packages: npx playwright-core install-deps webkit"
say "fetching the Temporal CLI test fixture"
npm run update -- temporal-cli

say "done. Use: export PATH=\"$bin:\$PATH\""
