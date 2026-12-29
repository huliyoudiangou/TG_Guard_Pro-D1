#!/usr/bin/env bash
set -euo pipefail

INSTALL_DIR="${TG_GUARD_INSTALL_DIR:-$HOME/TG_Guard_Pro}"
REPOSITORY="${TG_GUARD_REPO:-}"
BRANCH="main"
SOURCE_DIR=""
FRESH_SETUP=0
PREPARE_ONLY=0

usage() {
  cat <<'EOF'
Usage: bash scripts/install.sh [options]

Options:
  --install-dir <dir>   Persistent install directory (default: ~/TG_Guard_Pro)
  --repository <owner/repo>  GitHub repository (or env TG_GUARD_REPO)
  --branch <branch>     Branch for ZIP download (default: main)
  --source-dir <dir>    Copy from local source directory instead of GitHub
  --fresh-setup         Run full setup instead of quick update
  --prepare-only        Prepare files and npm dependencies only; do not deploy
  -h, --help            Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --install-dir) INSTALL_DIR="${2:?--install-dir requires a value}"; shift 2 ;;
    --repository|--repo) REPOSITORY="${2:?--repository requires a value}"; shift 2 ;;
    --branch) BRANCH="${2:?--branch requires a value}"; shift 2 ;;
    --source-dir) SOURCE_DIR="${2:?--source-dir requires a value}"; shift 2 ;;
    --fresh-setup) FRESH_SETUP=1; shift ;;
    --prepare-only) PREPARE_ONLY=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

for cmd in node npm; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Missing required command: $cmd" >&2
    if [[ "$(uname -s)" == "Darwin" ]]; then
      echo "On macOS, install Node.js 20+ from https://nodejs.org/ (curl/unzip are usually preinstalled)." >&2
    else
      echo "Debian/Ubuntu example: sudo apt update && sudo apt install -y curl unzip nodejs npm" >&2
    fi
    exit 1
  fi
done

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [[ "$NODE_MAJOR" -lt 20 ]]; then
  echo "Node.js 20+ is required (found $(node -v)). Recommend Node.js 22 or 24 LTS: https://nodejs.org/" >&2
  exit 1
fi

PROXY_URL="${HTTPS_PROXY:-${https_proxy:-${HTTP_PROXY:-${http_proxy:-}}}}"
if [[ -z "$PROXY_URL" ]] && command -v scutil >/dev/null 2>&1; then
  PROXY_URL="$(scutil --proxy | awk '
    /HTTPSProxy :/ { hp=$3 }
    /HTTPSPort :/ { hpport=$3 }
    /HTTPProxy :/ { p=$3 }
    /HTTPPort :/ { pport=$3 }
    END {
      if (hp != "" && hpport != "") printf "http://%s:%s", hp, hpport;
      else if (p != "" && pport != "") printf "http://%s:%s", p, pport;
    }')"
fi
if [[ -n "$PROXY_URL" ]]; then
  case "$PROXY_URL" in
    *://*) ;;
    *) PROXY_URL="http://$PROXY_URL" ;;
  esac
  export HTTPS_PROXY="$PROXY_URL" HTTP_PROXY="$PROXY_URL" https_proxy="$PROXY_URL" http_proxy="$PROXY_URL"
  echo "Proxy enabled for installer and Wrangler: $(echo "$PROXY_URL" | sed -E 's#//[^/@]+@#//***@#')"
fi

TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/tg-guard-install.XXXXXX")"
cleanup() { rm -rf "$TMP_ROOT"; }
trap cleanup EXIT

SCRIPT_SOURCE_DIR=""
if [[ -n "${BASH_SOURCE[0]:-}" ]]; then
  CANDIDATE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." 2>/dev/null && pwd || true)"
  if [[ -n "$CANDIDATE" && -f "$CANDIDATE/package.json" && -f "$CANDIDATE/src/index.js" ]]; then
    SCRIPT_SOURCE_DIR="$CANDIDATE"
  fi
fi
if [[ -z "$SOURCE_DIR" && -n "$SCRIPT_SOURCE_DIR" ]]; then
  SOURCE_DIR="$SCRIPT_SOURCE_DIR"
fi

if [[ -z "$SOURCE_DIR" ]]; then
  for cmd in curl unzip; do
    if ! command -v "$cmd" >/dev/null 2>&1; then
      echo "Remote download requires '$cmd'. Please install it first (on Debian/Ubuntu: sudo apt install -y curl unzip)." >&2
      exit 1
    fi
  done
  if [[ ! "$REPOSITORY" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
    echo "Remote install requires --repository '<GitHub user>/<repo>' (or env TG_GUARD_REPO)." >&2
    exit 1
  fi
  ZIP_FILE="$TMP_ROOT/source.zip"
  CURL_ARGS=(-L --fail -sS --max-time 180 -H "User-Agent: tg-guard-installer" -o "$ZIP_FILE")
  if [[ -n "$PROXY_URL" ]]; then CURL_ARGS+=(-x "$PROXY_URL"); fi
  URLS=(
    "https://api.github.com/repos/$REPOSITORY/zipball/$BRANCH"
    "https://github.com/$REPOSITORY/archive/refs/heads/$BRANCH.zip"
    "https://codeload.github.com/$REPOSITORY/zip/refs/heads/$BRANCH"
  )
  DOWNLOADED=0
  for url in "${URLS[@]}"; do
    if curl "${CURL_ARGS[@]}" "$url" && [[ -f "$ZIP_FILE" ]] && [[ "$(wc -c < "$ZIP_FILE")" -gt 20000 ]]; then
      DOWNLOADED=1
      break
    fi
  done
  if [[ "$DOWNLOADED" -ne 1 ]]; then
    echo "Failed to download $REPOSITORY from GitHub (tried API, github.com and codeload). Check network/proxy." >&2
    exit 1
  fi
  mkdir -p "$TMP_ROOT/unzip"
  unzip -q "$ZIP_FILE" -d "$TMP_ROOT/unzip"
  SOURCE_DIR="$(find "$TMP_ROOT/unzip" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
fi

SOURCE_ROOT="$(cd "$SOURCE_DIR" && pwd)"
if [[ ! -f "$SOURCE_ROOT/package.json" || ! -f "$SOURCE_ROOT/src/index.js" ]]; then
  echo "Invalid source directory (missing package.json or src/index.js): $SOURCE_ROOT" >&2
  exit 1
fi

mkdir -p "$INSTALL_DIR"
TARGET_FULL="$(cd "$INSTALL_DIR" && pwd)"
if [[ "$SOURCE_ROOT" != "$TARGET_FULL" ]]; then
  case "$TARGET_FULL" in
    /|"$HOME"|"") echo "Unsafe install directory: $TARGET_FULL" >&2; exit 1 ;;
  esac

  OLD_WJ="$TMP_ROOT/old-wrangler.json"
  if [[ -f "$TARGET_FULL/wrangler.json" ]]; then
    cp "$TARGET_FULL/wrangler.json" "$OLD_WJ"
  fi

  for dir in src scripts migrations test; do
    if [[ -d "$TARGET_FULL/$dir" ]]; then rm -rf "$TARGET_FULL/$dir"; fi
    if [[ -d "$SOURCE_ROOT/$dir" ]]; then cp -R "$SOURCE_ROOT/$dir" "$TARGET_FULL/$dir"; fi
  done
  for file in package.json package-lock.json wrangler.json .dev.vars.example .gitignore README.md LICENSE; do
    if [[ -f "$SOURCE_ROOT/$file" ]]; then cp "$SOURCE_ROOT/$file" "$TARGET_FULL/$file"; fi
  done

  # Preserve local database_id, Worker/D1 names and .dev.vars (without writing BOM).
  node - "$TARGET_FULL/wrangler.json" "$OLD_WJ" <<'NODE'
const fs = require('fs');
const [target, oldFile] = process.argv.slice(2);
const current = JSON.parse(fs.readFileSync(target, 'utf8').replace(/^\uFEFF/, ''));
if (fs.existsSync(oldFile)) {
  const old = JSON.parse(fs.readFileSync(oldFile, 'utf8').replace(/^\uFEFF/, ''));
  const oldId = String(old.d1_databases?.[0]?.database_id || '');
  const real = oldId && !oldId.startsWith('<') && oldId !== '00000000-0000-0000-0000-000000000000';
  if (real) {
    if (old.name) current.name = old.name;
    current.d1_databases[0].database_id = oldId;
    if (old.d1_databases?.[0]?.database_name) current.d1_databases[0].database_name = old.d1_databases[0].database_name;
  }
}
fs.writeFileSync(target, JSON.stringify(current, null, 2) + '\n', { encoding: 'utf8' });
NODE
fi

cd "$TARGET_FULL"
if [[ -f package-lock.json ]]; then
  npm ci --no-audit --no-fund
else
  npm install --no-audit --no-fund
fi

if [[ "$PREPARE_ONLY" -eq 1 ]]; then
  echo "✅ Code prepared at $TARGET_FULL (prepare-only, not deployed)."
  exit 0
fi

SETUP_ARGS=("scripts/setup-local.mjs")
QUICK_MODE="$(node - "$TARGET_FULL/wrangler.json" "$TARGET_FULL/.guard-state.json" <<'NODE'
const fs = require('fs');
const [wjFile, stateFile] = process.argv.slice(2);
const wj = JSON.parse(fs.readFileSync(wjFile, 'utf8').replace(/^\uFEFF/, ''));
const id = String(wj.d1_databases?.[0]?.database_id || '');
const real = id && !id.startsWith('<') && id !== '00000000-0000-0000-0000-000000000000';
let complete = false;
try { complete = JSON.parse(fs.readFileSync(stateFile, 'utf8')).setupComplete === true; } catch {}
process.stdout.write(real && complete ? 'yes' : 'no');
NODE
)"
if [[ "$FRESH_SETUP" -eq 0 && "$QUICK_MODE" == "yes" ]]; then
  SETUP_ARGS+=("--update")
elif [[ "$FRESH_SETUP" -eq 1 ]]; then
  SETUP_ARGS+=("--fresh")
fi

if ! node "${SETUP_ARGS[@]}"; then
  echo "Setup returned non-zero. Re-run the same command to resume (existing D1 will be reused)." >&2
  exit 1
fi
