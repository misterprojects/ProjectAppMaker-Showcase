#!/usr/bin/env bash
set -euo pipefail

# Cross-platform launcher for ProjectAppmaker (macOS, Linux, Windows Git Bash / WSL)

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

MODE="dev"
OPEN_BROWSER="1"
PORT_OVERRIDE="${PORT:-}"
PORT="${PORT:-3000}"

for arg in "$@"; do
  case "$arg" in
    --prod|--production)
      MODE="prod"
      ;;
    --dev)
      MODE="dev"
      ;;
    --build)
      MODE="build"
      ;;
    --no-open)
      OPEN_BROWSER="0"
      ;;
    -h|--help)
      cat <<'EOF'
Usage: ./start.sh [OPTIONS]

Cross-platform launcher for ProjectAppmaker (macOS, Linux, Windows).

Options:
  --dev         Start in development mode (default)
  --prod        Build and start in production mode
  --build       Build production assets/binaries without starting
  --no-open     Do not automatically open the browser URL
  -h, --help    Show this help message
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $arg (use --help for usage)" >&2
      exit 1
      ;;
  esac
done

# 1. Detect Host OS
RAW_OS="$(uname -s 2>/dev/null || echo Unknown)"
HOST_OS="unknown"
IS_WSL=""

case "$RAW_OS" in
  Darwin*)
    HOST_OS="macos"
    ;;
  Linux*)
    HOST_OS="linux"
    if grep -qiE 'microsoft|wsl' /proc/version 2>/dev/null; then
      IS_WSL="1"
    fi
    ;;
  MINGW*|MSYS*|CYGWIN*)
    HOST_OS="windows"
    ;;
  *)
    HOST_OS="unknown"
    ;;
esac

echo "==> Detected OS: $HOST_OS ($RAW_OS${IS_WSL:+ / WSL})"

# 2. Container & FUSE Sandbox Compatibility (Linux / Docker)
IS_CONTAINER="0"
if [[ -f "/.dockerenv" ]] || [[ -n "${container:-}" ]] || [[ -n "${DOCKER_CONTAINER:-}" ]]; then
  IS_CONTAINER="1"
fi

if [[ "$HOST_OS" == "linux" ]]; then
  if [[ "$IS_CONTAINER" == "1" ]] || [[ ! -e "/dev/fuse" ]]; then
    export APPIMAGE_EXTRACT_AND_RUN=1
    export ELECTRON_DISABLE_SANDBOX=1
  fi
fi

# 3. Resolve Node.js & Package Manager (supports Windows npm.cmd under Git Bash)
if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js is required but was not found in PATH." >&2
  case "$HOST_OS" in
    macos)
      echo "Install Node.js LTS via Homebrew: brew install node" >&2
      ;;
    linux)
      echo "Install Node.js LTS (v20+) from https://nodejs.org or your distribution package manager." >&2
      ;;
    windows)
      echo "Install Node.js LTS from https://nodejs.org and restart Git Bash." >&2
      ;;
  esac
  exit 1
fi

NPM_BIN=""
if command -v npm >/dev/null 2>&1; then
  NPM_BIN="npm"
elif command -v npm.cmd >/dev/null 2>&1; then
  NPM_BIN="npm.cmd"
else
  echo "Error: npm was not found in PATH." >&2
  exit 1
fi

NPX_BIN=""
if command -v npx >/dev/null 2>&1; then
  NPX_BIN="npx"
elif command -v npx.cmd >/dev/null 2>&1; then
  NPX_BIN="npx.cmd"
fi

echo "==> Node $(node -v) · using $NPM_BIN"

if [[ -z "$PORT_OVERRIDE" ]]; then
  SAVED_PORT="$(node -e '
    const fs = require("fs");
    const os = require("os");
    const path = require("path");
    const cfgDir = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
    for (const folder of ["ProjectAppmaker", "GoogleAIStudio Appmaker"]) {
      const p = path.join(cfgDir, folder, "settings.json");
      try {
        const data = JSON.parse(fs.readFileSync(p, "utf8"));
        if (Number.isInteger(data.port) && data.port >= 1024 && data.port <= 65535) {
          process.stdout.write(String(data.port));
          break;
        }
      } catch {}
    }
  ' 2>/dev/null || true)"
  if [[ -n "$SAVED_PORT" ]]; then
    PORT="$SAVED_PORT"
  fi
fi

# 3b. On macOS, verify Xcode Command Line Tools for .dmg packaging and auto-install if missing
if [[ "$HOST_OS" == "macos" ]] && command -v xcode-select >/dev/null 2>&1; then
  if ! xcode-select -p >/dev/null 2>&1; then
    echo "==> Xcode Command Line Tools not found; launching installer (xcode-select --install)..."
    xcode-select --install >/dev/null 2>&1 || true
  fi
fi

# 4. Install dependencies if missing
if [[ ! -d "$SCRIPT_DIR/node_modules" ]]; then
  echo "==> Installing dependencies..."
  if ! "$NPM_BIN" install --no-audit --no-fund --loglevel=error; then
    echo "==> Retrying install with --legacy-peer-deps..."
    "$NPM_BIN" install --legacy-peer-deps --no-audit --no-fund --loglevel=error
  fi
fi

# 5. Browser launcher: prefers any currently open browser, else opens OS default browser
launch_in_browser() {
  local url="$1"

  case "$HOST_OS" in
    macos)
      local open_browser=""
      # First prefer the frontmost/active running browser via System Events if available
      if command -v osascript >/dev/null 2>&1; then
        open_browser="$(osascript -e '
          set browsers to {"Google Chrome", "Safari", "Arc", "Firefox", "Brave Browser", "Microsoft Edge", "Chromium", "Opera", "Vivaldi"}
          tell application "System Events"
            set runningApps to name of every application process
          end tell
          repeat with b in browsers
            if runningApps contains (b as text) then
              return b as text
            end if
          end repeat
          return ""
        ' 2>/dev/null || true)"
      fi

      # Fallback process check if System Events permission is not granted
      if [[ -z "$open_browser" ]]; then
        for app_name in "Google Chrome" "Safari" "Arc" "Firefox" "Brave Browser" "Microsoft Edge" "Chromium" "Opera" "Vivaldi"; do
          if pgrep -x "$app_name" >/dev/null 2>&1 || pgrep -fi "/${app_name}.app/" >/dev/null 2>&1; then
            open_browser="$app_name"
            break
          fi
        done
      fi

      if [[ -n "$open_browser" ]]; then
        echo "==> Opening $url in running browser: $open_browser"
        open -a "$open_browser" "$url" >/dev/null 2>&1 || open "$url" >/dev/null 2>&1 || true
      else
        echo "==> Opening $url in default browser"
        open "$url" >/dev/null 2>&1 || true
      fi
      ;;

    linux)
      if [[ -n "$IS_WSL" ]] && command -v cmd.exe >/dev/null 2>&1; then
        local win_browser=""
        if command -v tasklist.exe >/dev/null 2>&1; then
          local procs
          procs="$(tasklist.exe /NH 2>/dev/null || true)"
          for exe in chrome.exe msedge.exe firefox.exe brave.exe opera.exe vivaldi.exe; do
            if echo "$procs" | grep -qi "^${exe}"; then
              win_browser="$exe"
              break
            fi
          done
        fi
        if [[ -n "$win_browser" ]]; then
          echo "==> Opening $url in running Windows browser: $win_browser"
          cmd.exe /c start "" "$win_browser" "$url" >/dev/null 2>&1 || cmd.exe /c start "" "$url" >/dev/null 2>&1 || true
        else
          echo "==> Opening $url in Windows default browser"
          cmd.exe /c start "" "$url" >/dev/null 2>&1 || true
        fi
        return 0
      fi

      local linux_browser=""
      for pair in \
        "google-chrome:google-chrome" \
        "chrome:google-chrome" \
        "chromium:chromium" \
        "chromium-browser:chromium-browser" \
        "firefox:firefox" \
        "brave:brave-browser" \
        "brave-browser:brave-browser" \
        "microsoft-edge:microsoft-edge" \
        "msedge:microsoft-edge" \
        "opera:opera" \
        "vivaldi:vivaldi"; do
        local proc_name="${pair%%:*}"
        local bin_name="${pair##*:}"
        if pgrep -fi "$proc_name" >/dev/null 2>&1 && command -v "$bin_name" >/dev/null 2>&1; then
          linux_browser="$bin_name"
          break
        fi
      done

      if [[ -n "$linux_browser" ]]; then
        echo "==> Opening $url in running browser: $linux_browser"
        "$linux_browser" "$url" >/dev/null 2>&1 &
      elif command -v xdg-open >/dev/null 2>&1; then
        echo "==> Opening $url in default browser"
        xdg-open "$url" >/dev/null 2>&1 &
      elif command -v sensible-browser >/dev/null 2>&1; then
        echo "==> Opening $url in default browser"
        sensible-browser "$url" >/dev/null 2>&1 &
      fi
      ;;

    windows)
      local win_browser=""
      if command -v tasklist >/dev/null 2>&1; then
        local procs
        procs="$(tasklist /NH 2>/dev/null || true)"
        for exe in chrome.exe msedge.exe firefox.exe brave.exe opera.exe vivaldi.exe arc.exe; do
          if echo "$procs" | grep -qi "^${exe}"; then
            win_browser="$exe"
            break
          fi
        done
      fi

      if [[ -n "$win_browser" ]]; then
        echo "==> Opening $url in running browser: $win_browser"
        cmd.exe /c start "" "$win_browser" "$url" >/dev/null 2>&1 || cmd.exe /c start "" "$url" >/dev/null 2>&1 || true
      elif command -v cmd.exe >/dev/null 2>&1; then
        echo "==> Opening $url in default browser"
        cmd.exe /c start "" "$url" >/dev/null 2>&1 || true
      elif command -v start >/dev/null 2>&1; then
        echo "==> Opening $url in default browser"
        start "$url" >/dev/null 2>&1 || true
      fi
      ;;
  esac
}

open_url_when_ready() {
  local url="$1"
  if [[ "$OPEN_BROWSER" != "1" ]] || [[ "$IS_CONTAINER" == "1" ]]; then
    return 0
  fi
  if [[ "$HOST_OS" == "linux" ]] && [[ -z "$IS_WSL" ]] && [[ -z "${DISPLAY:-}" ]] && [[ -z "${WAYLAND_DISPLAY:-}" ]]; then
    return 0
  fi

  (
    for _ in $(seq 1 60); do
      if node -e "fetch('$url').then(() => process.exit(0)).catch(() => process.exit(1))" >/dev/null 2>&1; then
        launch_in_browser "$url"
        exit 0
      fi
      sleep 0.5
    done
  ) &
}

# 6. Detect Tauri or Electron Desktop Bundle vs Web Studio App
if [[ -f "$SCRIPT_DIR/src-tauri/tauri.conf.json" ]] || [[ -f "$SCRIPT_DIR/tauri.conf.json" ]]; then
  echo "==> Tauri desktop project detected"
  export PATH="$HOME/.cargo/bin:/opt/homebrew/opt/rustup/bin:/opt/homebrew/bin:/usr/local/opt/rustup/bin:/usr/local/bin:$PATH"
  if [[ -f "$HOME/.cargo/env" ]]; then
    # shellcheck disable=SC1091
    source "$HOME/.cargo/env"
  fi
  if ! command -v rustc >/dev/null 2>&1 || ! command -v cargo >/dev/null 2>&1; then
    if command -v rustup >/dev/null 2>&1; then
      echo "==> rustup found without active toolchain; installing stable..."
      rustup toolchain install stable --profile minimal
      rustup default stable
    else
      echo "==> Rust toolchain (rustc/cargo) missing; installing via rustup..."
      curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain stable --profile minimal
    fi
    export PATH="$HOME/.cargo/bin:/opt/homebrew/opt/rustup/bin:/opt/homebrew/bin:/usr/local/opt/rustup/bin:/usr/local/bin:$PATH"
    if [[ -f "$HOME/.cargo/env" ]]; then
      # shellcheck disable=SC1091
      source "$HOME/.cargo/env"
    fi
  fi
  if [[ "$HOST_OS" == "linux" ]] && command -v pkg-config >/dev/null 2>&1; then
    if ! pkg-config --exists webkit2gtk-4.1 2>/dev/null; then
      echo "==> Warning: libwebkit2gtk-4.1-dev not found. On Debian/Ubuntu run:"
      echo "    sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf"
    fi
  fi
  if [[ -n "$NPX_BIN" ]] && ! "$NPX_BIN" --no-install tauri --version >/dev/null 2>&1; then
    echo "==> Installing @tauri-apps/cli..."
    "$NPM_BIN" install -D @tauri-apps/cli --no-audit --no-fund --loglevel=error
  fi
  if [[ "$MODE" == "build" ]]; then
    exec env CI=true "$NPX_BIN" tauri build
  fi
  exec "$NPX_BIN" tauri dev
fi

if [[ -f "$SCRIPT_DIR/electron/main.ts" ]]; then
  echo "==> Electron desktop project detected"
  if [[ "$MODE" == "build" ]]; then
    "$NPM_BIN" run build
    echo "==> Desktop build complete."
    exit 0
  fi

  "$NPM_BIN" run build
  ELECTRON_ARGS=(".")
  if [[ "$IS_CONTAINER" == "1" ]] || { [[ "$HOST_OS" == "linux" ]] && [[ ! -e "/dev/fuse" ]]; }; then
    ELECTRON_ARGS=("--no-sandbox" ".")
  fi

  if [[ -n "$NPX_BIN" ]]; then
    exec "$NPX_BIN" electron "${ELECTRON_ARGS[@]}"
  else
    exec "$NPM_BIN" start
  fi
fi

# Web Studio Server (server.ts)
export PORT
APP_URL_LOCAL="http://localhost:${PORT}"

if [[ "$MODE" == "build" ]]; then
  echo "==> Building production web bundle..."
  "$NPM_BIN" run build
  echo "==> Build finished."
  exit 0
fi

if [[ "$MODE" == "prod" ]]; then
  echo "==> Building production bundle..."
  "$NPM_BIN" run build
  export NODE_ENV=production
  echo "==> Starting ProjectAppmaker (production) at $APP_URL_LOCAL"
  open_url_when_ready "$APP_URL_LOCAL"
  if [[ -n "$NPX_BIN" ]]; then
    exec "$NPX_BIN" tsx server.ts
  else
    exec node server.ts
  fi
fi

echo "==> Starting ProjectAppmaker at $APP_URL_LOCAL"
open_url_when_ready "$APP_URL_LOCAL"
exec "$NPM_BIN" run dev
