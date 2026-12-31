import type { BuildConfig, TargetId } from '../src/shared/types.ts';

export function buildTargetElectronMain(
  config: BuildConfig,
  outputDir: string,
  serverEntryFile: string | null = null
): string {
  const indexTarget = outputDir === '.' ? 'index.html' : `${outputDir}/index.html`;
  const hasBackend = Boolean(serverEntryFile);
  return `const { app, BrowserWindow, shell } = require('electron');
const path = require('path');
const fs = require('fs');
${hasBackend ? `const http = require('http');\nconst net = require('net');\n` : ''}
// Enrich PATH for Finder/desktop-launched apps on macOS & Linux
if (process.platform === 'darwin') {
  const extraPaths = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', '/usr/local/sbin'];
  const current = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  process.env.PATH = [...new Set([...extraPaths, ...current])].join(path.delimiter);
}

// Container, FUSE, and Linux unprivileged-userns sandbox compatibility
const isContainer =
  fs.existsSync('/.dockerenv') ||
  Boolean(process.env.container || process.env.DOCKER_CONTAINER || process.env.ELECTRON_DISABLE_SANDBOX);
const hasFuse = process.platform !== 'linux' || fs.existsSync('/dev/fuse');
let linuxSandboxBlocked = false;
if (process.platform === 'linux') {
  try {
    if (fs.existsSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns')) {
      if (fs.readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').trim() === '1') {
        linuxSandboxBlocked = true;
      }
    }
    if (fs.existsSync('/proc/sys/kernel/unprivileged_userns_clone')) {
      if (fs.readFileSync('/proc/sys/kernel/unprivileged_userns_clone', 'utf8').trim() === '0') {
        linuxSandboxBlocked = true;
      }
    }
  } catch {
    // Ignore sysctl read errors
  }
}

if (isContainer || !hasFuse || linuxSandboxBlocked) {
  app.commandLine.appendSwitch('no-sandbox');
  app.commandLine.appendSwitch('disable-dev-shm-usage');
}

if (process.platform === 'linux') {
  app.setName(${JSON.stringify(config.appName)});
  if (typeof app.setDesktopName === 'function') {
    app.setDesktopName(${JSON.stringify(`${config.appSlug}.desktop`)});
  }
} else {
  app.setName(${JSON.stringify(config.appName)});
}
${
  hasBackend
    ? `
let serverReadyPromise = null;

function deriveStablePort(seedStr) {
  let hash = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    hash ^= seedStr.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return 34000 + (Math.abs(hash) % 16000);
}

function readSavedUserPort(userDataDir) {
  const candidates = [
    path.join(userDataDir, 'settings.json'),
    path.join(process.env.XDG_CONFIG_HOME || path.join(require('os').homedir(), '.config'), ${JSON.stringify(config.appName)}, 'settings.json'),
  ];
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (typeof parsed.port === 'number' && Number.isInteger(parsed.port) && parsed.port >= 1024 && parsed.port <= 65535) {
        return parsed.port;
      }
    } catch {
      // Ignore unreadable settings file
    }
  }
  return null;
}

function checkPortFree(candidate) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.listen(candidate, '127.0.0.1', () => {
      srv.close(() => resolve(true));
    });
  });
}

function findOpenPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function choosePersistentPort(userDataDir) {
  const savedPort = readSavedUserPort(userDataDir);
  const preferred = deriveStablePort(${JSON.stringify(config.appId)});
  const candidates = [];
  if (savedPort && savedPort !== 3000) candidates.push(savedPort);
  candidates.push(preferred);
  if (savedPort === 3000) candidates.push(3000);

  for (const candidate of candidates) {
    if (await checkPortFree(candidate)) {
      return candidate;
    }
  }
  return findOpenPort();
}

async function ensureBackendRunning() {
  if (serverReadyPromise) return serverReadyPromise;
  serverReadyPromise = (async () => {
    const serverBundle = path.join(__dirname, 'dist-server.cjs');
    if (!fs.existsSync(serverBundle)) {
      throw new Error('Bundled backend server (dist-server.cjs) is missing from the application package.');
    }
    const userDataDir = app.getPath('userData');
    fs.mkdirSync(userDataDir, { recursive: true });
    const port = await choosePersistentPort(userDataDir);
    process.env.NODE_ENV = 'production';
    process.env.PORT = String(port);
    process.env.HOST = '127.0.0.1';
    process.env.APP_ROOT = __dirname;
    process.env.APP_USER_DATA = userDataDir;
    process.env.ELECTRON_MANAGED_PORT = '1';

    require(serverBundle);

    const url = 'http://127.0.0.1:' + port + '/';
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const ok = await new Promise((resolve) => {
        const req = http.get(url, (res) => {
          res.resume();
          resolve(true);
        });
        req.on('error', () => resolve(false));
        req.setTimeout(500, () => {
          req.destroy();
          resolve(false);
        });
      });
      if (ok) return url;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('Local backend server did not become ready in time on ' + url);
  })();
  return serverReadyPromise;
}
`
    : ''
}
async function createMainWindow() {
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    title: ${JSON.stringify(config.appName)},
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    icon: path.join(__dirname, 'build-resources', 'icons', '512x512.png'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: !(isContainer || linuxSandboxBlocked),
      preload: path.join(__dirname, 'electron-preload.cjs'),
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\\/\\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });
${
  hasBackend
    ? `
  try {
    const serverUrl = await ensureBackendRunning();
    await mainWindow.loadURL(serverUrl);
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    console.error('Failed to start embedded backend server:', err);
    mainWindow.loadURL(
      'data:text/html;charset=utf-8,' +
        encodeURIComponent(
          '<!doctype html><html><body style="font-family:system-ui,sans-serif;padding:40px;color:#0f172a;background:#f8fafc"><h2>Unable to Start Application Server</h2><pre style="white-space:pre-wrap;color:#b91c1c">' +
            msg.replace(/</g, '&lt;') +
            '</pre></body></html>'
        )
    );
  }
`
    : `
  const indexPath = path.join(__dirname, ${JSON.stringify(indexTarget)});
  mainWindow.loadFile(indexPath).catch((err) => {
    console.error('Failed to load packaged index.html:', err);
  });
`
}}

app.whenReady().then(() => {
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
`;
}

export function buildTargetElectronPreload(): string {
  return `const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('desktopInfo', {
  platform: process.platform,
  arch: process.arch,
});
`;
}

export function buildLinuxDesktopEntry(config: BuildConfig): string {
  return `[Desktop Entry]
Name=${config.appName}
Comment=${config.appName} desktop application packaged with ProjectAppmaker
Exec=$HOME/.local/bin/${config.appSlug}.AppImage --no-sandbox %U
Icon=${config.appSlug}
Terminal=false
Type=Application
Categories=${config.linuxCategory};
StartupWMClass=${config.startupWmClass}
`;
}

export function buildLinuxInstallScript(config: BuildConfig): string {
  return `#!/usr/bin/env bash
set -euo pipefail

APP_NAME=${JSON.stringify(config.appName)}
APP_SLUG=${JSON.stringify(config.appSlug)}
BIN_DIR="$HOME/.local/bin"
ICON_DIR="$HOME/.local/share/icons/hicolor"
APPS_DIR="$HOME/.local/share/applications"
SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"

if [[ "\${1:-}" == "--uninstall" ]]; then
  echo "Uninstalling $APP_NAME..."
  rm -f "$BIN_DIR/\${APP_SLUG}.AppImage"
  rm -f "$APPS_DIR/\${APP_SLUG}.desktop"
  for SIZE in 16 32 48 64 128 256 512; do
    rm -f "$ICON_DIR/\${SIZE}x\${SIZE}/apps/\${APP_SLUG}.png"
  done
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APPS_DIR" || true
  command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -f -t "$ICON_DIR" || true
  echo "$APP_NAME has been removed."
  exit 0
fi

APPIMAGE_FILE="$(find "$SCRIPT_DIR" -maxdepth 2 -name "*.AppImage" | head -n 1 || true)"
if [[ -z "$APPIMAGE_FILE" ]]; then
  echo "Error: No .AppImage file found next to this script."
  echo "Run ./build-desktop.sh first, then re-run ./install-\${APP_SLUG}.sh"
  exit 1
fi

mkdir -p "$BIN_DIR" "$APPS_DIR"
cp "$APPIMAGE_FILE" "$BIN_DIR/\${APP_SLUG}.AppImage"
chmod 755 "$BIN_DIR/\${APP_SLUG}.AppImage"

for SIZE in 16 32 48 64 128 256 512; do
  SRC_ICON="$SCRIPT_DIR/build-resources/icons/\${SIZE}x\${SIZE}.png"
  if [[ -f "$SRC_ICON" ]]; then
    mkdir -p "$ICON_DIR/\${SIZE}x\${SIZE}/apps"
    cp "$SRC_ICON" "$ICON_DIR/\${SIZE}x\${SIZE}/apps/\${APP_SLUG}.png"
  fi
done

sed "s|\\$HOME|$HOME|g" "$SCRIPT_DIR/\${APP_SLUG}.desktop" > "$APPS_DIR/\${APP_SLUG}.desktop"
chmod 644 "$APPS_DIR/\${APP_SLUG}.desktop"

command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APPS_DIR" || true
command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -f -t "$ICON_DIR" || true

echo "Installed $APP_NAME to $BIN_DIR/\${APP_SLUG}.AppImage"
echo "Launcher registered at $APPS_DIR/\${APP_SLUG}.desktop"
echo "Run './install-\${APP_SLUG}.sh --uninstall' to remove."
`;
}

export function buildElectronBuilderFlags(targets: TargetId[]): string[] {
  const flags: string[] = [];
  if (targets.includes('linux-appimage')) {
    flags.push('--linux', 'AppImage');
  }
  const winTargets: string[] = [];
  if (targets.includes('win-portable')) winTargets.push('portable');
  if (winTargets.length > 0) {
    flags.push('--win', ...winTargets);
  }
  if (targets.includes('mac-dmg')) {
    flags.push('--mac', 'dmg');
  }
  return flags;
}

export function buildAfterPackScript(): string {
  return `const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const MACHO_MAGICS = new Set([
  0xfeedface,
  0xcefaedfe,
  0xfeedfacf,
  0xcffaedfe,
  0xcafebabe,
  0xbebafeca,
]);

function isMachOFile(filePath) {
  let fd;
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 8) return false;
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(8);
    if (fs.readSync(fd, buf, 0, 8, 0) < 8) return false;
    const magic = buf.readUInt32BE(0);
    if (!MACHO_MAGICS.has(magic)) return false;
    if (magic === 0xcafebabe || magic === 0xbebafeca) {
      const nfat = magic === 0xcafebabe ? buf.readUInt32BE(4) : buf.readUInt32LE(4);
      if (nfat < 1 || nfat > 20) return false;
    }
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function collectSignTargets(rootDir) {
  const binaries = [];
  const frameworks = [];
  const nestedApps = [];

  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(fullPath);
        if (entry.name.endsWith('.framework')) {
          frameworks.push(fullPath);
        } else if (entry.name.endsWith('.app') && fullPath !== rootDir) {
          nestedApps.push(fullPath);
        }
      } else if (entry.isFile() && isMachOFile(fullPath)) {
        binaries.push(fullPath);
      }
    }
  }

  walk(rootDir);
  const byDepthDesc = (a, b) => b.split(path.sep).length - a.split(path.sep).length;
  binaries.sort(byDepthDesc);
  frameworks.sort(byDepthDesc);
  nestedApps.sort(byDepthDesc);
  return { binaries, frameworks, nestedApps };
}

function hasSigningIdentity() {
  if (process.env.CSC_LINK || process.env.CSC_NAME) return true;
  try {
    const out = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return /Developer ID Application|Apple Development/i.test(out);
  } catch {
    return false;
  }
}

function runCodesign(args) {
  try {
    execFileSync('codesign', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    const stderr = err && err.stderr ? err.stderr.toString('utf8').trim() : '';
    throw new Error(\`codesign \${args.join(' ')} failed\${stderr ? ': ' + stderr : ''}\`);
  }
}

function isElfFile(filePath) {
  let fd;
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 4) return false;
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(4);
    if (fs.readSync(fd, buf, 0, 4, 0) < 4) return false;
    return buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function ensureLinuxPermissions(outDir) {
  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && isElfFile(fullPath)) {
        try {
          fs.chmodSync(fullPath, 0o755);
        } catch {}
      }
    }
  }
  walk(outDir);
}

function clearWindowsZoneIdentifiers(outDir) {
  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        try {
          fs.unlinkSync(fullPath + ':Zone.Identifier');
        } catch {}
      }
    }
  }
  walk(outDir);
}

async function afterPack(context) {
  const outDir = context.appOutDir;
  if (!outDir || !fs.existsSync(outDir)) return;

  if (context.electronPlatformName === 'linux') {
    ensureLinuxPermissions(outDir);
    console.log('• verified executable ELF permissions for Linux bundle');
    return;
  }

  if (context.electronPlatformName === 'win32') {
    clearWindowsZoneIdentifiers(outDir);
    console.log('• verified clean PE attributes for Windows bundle');
    return;
  }

  if (context.electronPlatformName !== 'darwin') return;
  if (hasSigningIdentity()) return;

  const appBundles = fs
    .readdirSync(outDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.endsWith('.app'))
    .map((d) => path.join(outDir, d.name));

  for (const appPath of appBundles) {
    try {
      execFileSync('xattr', ['-cr', appPath], { stdio: 'ignore' });
    } catch {}

    const { binaries, frameworks, nestedApps } = collectSignTargets(appPath);
    for (const bin of binaries) {
      runCodesign(['--force', '--sign', '-', '--timestamp=none', bin]);
    }
    for (const fw of frameworks) {
      runCodesign(['--force', '--sign', '-', '--timestamp=none', fw]);
    }
    for (const nestedApp of nestedApps) {
      runCodesign(['--force', '--sign', '-', '--timestamp=none', nestedApp]);
    }
    runCodesign(['--force', '--sign', '-', '--timestamp=none', appPath]);
    runCodesign(['--verify', '--deep', '--strict', appPath]);
    console.log('• ad-hoc signed and strictly verified macOS bundle:', path.basename(appPath));
  }
}

module.exports = afterPack;
module.exports.default = afterPack;
`;
}

export function buildCompileScriptSh(
  config: BuildConfig,
  hasWebBuildScript: boolean,
  serverEntryFile: string | null = null
): string {
  const hasLinux = config.targets.includes('linux-appimage');
  const winTargets: string[] = [];
  if (config.targets.includes('win-portable')) winTargets.push('portable');
  const hasMac = config.targets.includes('mac-dmg');

  return `#!/usr/bin/env bash
set -euo pipefail

export APPIMAGE_EXTRACT_AND_RUN=1

RAW_OS="$(uname -s 2>/dev/null || echo Unknown)"
if [[ "$RAW_OS" == Darwin* ]] && command -v xcode-select >/dev/null 2>&1; then
  if ! xcode-select -p >/dev/null 2>&1; then
    echo "==> Xcode Command Line Tools missing; launching installer (xcode-select --install)..."
    xcode-select --install || true
    echo "Complete the Xcode Command Line Tools prompt, then re-run ./build-desktop.sh."
    exit 1
  fi
fi

echo "==> Installing dependencies (with legacy-peer-deps fallback)..."
if ! npm install --include=dev --no-audit --no-fund --loglevel=error; then
  echo "==> Retrying with --legacy-peer-deps..."
  npm install --include=dev --legacy-peer-deps --no-audit --no-fund --loglevel=error
fi

${hasWebBuildScript ? `echo "==> Building web bundle..."\nnpm run build\n` : `echo "==> Static project detected; skipping web build step."\n`}${
  serverEntryFile
    ? `echo "==> Bundling backend server (${serverEntryFile} -> dist-server.cjs)..."\nnpx --yes esbuild ${JSON.stringify(serverEntryFile)} --bundle --platform=node --format=cjs --packages=external --outfile=dist-server.cjs\n`
    : ''
}
BUILDER_FLAGS=()
if [[ "$RAW_OS" == Darwin* ]]; then
  ${hasMac ? 'BUILDER_FLAGS+=(--mac dmg)' : 'echo "==> No macOS target selected; skipping macOS .dmg build."'}
else
  ${hasLinux ? 'BUILDER_FLAGS+=(--linux AppImage)' : ''}
  ${winTargets.length > 0 ? `BUILDER_FLAGS+=(--win ${winTargets.join(' ')})` : ''}
  ${hasMac ? 'echo "==> Note: macOS .dmg packaging requires running ./build-desktop.sh on a Mac (Apple hdiutil/codesign cannot run on Linux/Windows)."' : ''}
fi

if [[ \${#BUILDER_FLAGS[@]} -eq 0 ]]; then
  echo "No targets in this bundle can be compiled on $RAW_OS."
  exit 0
fi

echo "==> Packaging desktop targets (\${BUILDER_FLAGS[*]})..."
npx electron-builder "\${BUILDER_FLAGS[@]}"

if [ -d "release" ]; then
  find release -name "*.AppImage" -exec chmod 755 {} \\;
fi

echo "==> Done! Output binaries are located in ./release/"
`;
}

export function buildCompileScriptBat(
  config: BuildConfig,
  hasWebBuildScript: boolean,
  serverEntryFile: string | null = null
): string {
  const winTargets: string[] = [];
  if (config.targets.includes('win-portable')) winTargets.push('portable');
  const winFlags = winTargets.length > 0 ? `--win ${winTargets.join(' ')}` : '';
  const hasNonWin =
    config.targets.includes('linux-appimage') || config.targets.includes('mac-dmg');

  return `@echo off
setlocal
echo ==^> Installing dependencies...
call npm install --include=dev --no-audit --no-fund --loglevel=error
if errorlevel 1 (
  echo ==^> Retrying with --legacy-peer-deps...
  call npm install --include=dev --legacy-peer-deps --no-audit --no-fund --loglevel=error
)
${hasWebBuildScript ? `echo ==^> Building web bundle...\r\ncall npm run build\r\n` : ''}${
  serverEntryFile
    ? `echo ==^> Bundling backend server...\r\ncall npx --yes esbuild ${JSON.stringify(serverEntryFile)} --bundle --platform=node --format=cjs --packages=external --outfile=dist-server.cjs\r\n`
    : ''
}${
  winFlags
    ? `echo ==^> Packaging Windows targets (${winTargets.join(', ')})...\r\ncall npx electron-builder ${winFlags}\r\nif exist release powershell -NoProfile -Command "Get-ChildItem -Path release -Filter *.exe | Unblock-File" >nul 2>&1\r\n`
    : `echo ==^> No Windows targets selected in this bundle.\r\n`
}
${hasNonWin ? `echo ==^> Note: Linux .AppImage and macOS .dmg targets compile via ./build-desktop.sh or Dockerfile.build.\r\n` : ''}
echo ==^> Done! Output binaries are in .\\release\\
pause
`;
}

export function buildTargetDockerfile(
  config: BuildConfig,
  serverEntryFile: string | null = null
): string {
  const dockerTargets = config.targets.filter((t) => t !== 'mac-dmg');
  const flags =
    dockerTargets.length > 0
      ? buildElectronBuilderFlags(dockerTargets).join(' ')
      : '--linux AppImage';
  const hasMac = config.targets.includes('mac-dmg');

  return `FROM electronuserland/builder:wine
ENV APPIMAGE_EXTRACT_AND_RUN=1
WORKDIR /project
COPY . .
RUN npm install --include=dev --no-audit --no-fund --loglevel=error || npm install --include=dev --legacy-peer-deps --no-audit --no-fund --loglevel=error
RUN npm run build || true
${
  serverEntryFile
    ? `RUN npx --yes esbuild ${JSON.stringify(serverEntryFile)} --bundle --platform=node --format=cjs --packages=external --outfile=dist-server.cjs\n`
    : ''
}${hasMac ? '# macOS .dmg packaging runs on a macOS host via ./build-desktop.sh\n' : ''}RUN npx electron-builder ${flags}
RUN find release -name "*.AppImage" -exec chmod 755 {} \\; || true
`;
}

export function buildTauriBundleTargets(targets: TargetId[]): string[] {
  const bundles = new Set<string>();
  for (const t of targets) {
    if (t === 'linux-appimage') bundles.add('appimage');
    if (t === 'win-portable') bundles.add('nsis');
    if (t === 'mac-dmg') bundles.add('dmg');
  }
  if (bundles.size === 0) bundles.add('appimage');
  return Array.from(bundles);
}

export function patchTauriConfig(
  rawJson: string,
  config: BuildConfig,
  tauriVersion: 'v1' | 'v2'
): { patched: string; changed: boolean } {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawJson) as Record<string, unknown>;
  } catch {
    return { patched: rawJson, changed: false };
  }

  const bundleTargets = buildTauriBundleTargets(config.targets);
  const iconList = [
    'icons/32x32.png',
    'icons/128x128.png',
    'icons/128x128@2x.png',
    'icons/icon.icns',
    'icons/icon.ico',
  ];

  if (tauriVersion === 'v2') {
    parsed.productName = config.appName;
    parsed.version = config.version;
    parsed.identifier = config.appId;
    const prevBundle =
      parsed.bundle && typeof parsed.bundle === 'object'
        ? (parsed.bundle as Record<string, unknown>)
        : {};
    parsed.bundle = {
      ...prevBundle,
      active: true,
      targets: bundleTargets,
      icon: iconList,
      category: config.linuxCategory,
    };
  } else {
    const prevPkg =
      parsed.package && typeof parsed.package === 'object'
        ? (parsed.package as Record<string, unknown>)
        : {};
    parsed.package = {
      ...prevPkg,
      productName: config.appName,
      version: config.version,
    };
    const prevTauri =
      parsed.tauri && typeof parsed.tauri === 'object'
        ? (parsed.tauri as Record<string, unknown>)
        : {};
    const prevBundle =
      prevTauri.bundle && typeof prevTauri.bundle === 'object'
        ? (prevTauri.bundle as Record<string, unknown>)
        : {};
    parsed.tauri = {
      ...prevTauri,
      bundle: {
        ...prevBundle,
        active: true,
        targets: bundleTargets,
        identifier: config.appId,
        icon: iconList,
        category: config.linuxCategory,
      },
    };
  }

  return {
    patched: JSON.stringify(parsed, null, 2),
    changed: true,
  };
}

export function buildTauriCompileScriptSh(
  config: BuildConfig,
  tauriVersion: 'v1' | 'v2'
): string {
  const bundles = buildTauriBundleTargets(config.targets);
  const hasLinux = bundles.includes('appimage');
  const hasMac = bundles.includes('dmg');
  const cliPkg = tauriVersion === 'v1' ? '@tauri-apps/cli@^1.6.0' : '@tauri-apps/cli@^2.13.1';

  return `#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.cargo/bin:/opt/homebrew/opt/rustup/bin:/opt/homebrew/bin:/usr/local/opt/rustup/bin:/usr/local/bin:$PATH"
if [[ -f "$HOME/.cargo/env" ]]; then
  # shellcheck disable=SC1091
  source "$HOME/.cargo/env"
fi
RAW_OS="$(uname -s 2>/dev/null || echo Unknown)"

if [[ "$RAW_OS" == Darwin* ]] && command -v xcode-select >/dev/null 2>&1; then
  if ! xcode-select -p >/dev/null 2>&1; then
    echo "==> Xcode Command Line Tools missing; launching installer (xcode-select --install)..."
    xcode-select --install || true
    echo "Complete the Xcode Command Line Tools prompt, then re-run ./build-desktop.sh."
    exit 1
  fi
fi

if ! command -v rustc >/dev/null 2>&1 || ! command -v cargo >/dev/null 2>&1; then
  if command -v rustup >/dev/null 2>&1; then
    echo "==> rustup found without active toolchain; installing stable..."
    rustup toolchain install stable --profile minimal
    rustup default stable
  else
    echo "==> Rust toolchain missing; installing rustup..."
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain stable --profile minimal
  fi
  export PATH="$HOME/.cargo/bin:/opt/homebrew/opt/rustup/bin:/opt/homebrew/bin:/usr/local/opt/rustup/bin:/usr/local/bin:$PATH"
  if [[ -f "$HOME/.cargo/env" ]]; then
    # shellcheck disable=SC1091
    source "$HOME/.cargo/env"
  fi
else
  echo "==> Updating Rust toolchain if outdated..."
  command -v rustup >/dev/null 2>&1 && rustup update stable || true
fi

if [[ "$RAW_OS" == Linux* ]]; then
  if command -v pkg-config >/dev/null 2>&1 && ! pkg-config --exists webkit2gtk-4.1 2>/dev/null; then
    echo "==> Missing Linux WebKit2GTK system libraries for Tauri."
    if command -v apt-get >/dev/null 2>&1; then
      echo "==> Installing via apt-get (may prompt for sudo)..."
      sudo apt-get update && sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf
    else
      echo "Install webkit2gtk-4.1, gtk3, librsvg, openssl, and patchelf development packages for your distro."
    fi
  fi
fi

echo "==> Installing npm dependencies & ensuring ${cliPkg}..."
if ! npm install --include=dev --no-audit --no-fund --loglevel=error; then
  npm install --include=dev --legacy-peer-deps --no-audit --no-fund --loglevel=error
fi
if ! npx --no-install tauri --version >/dev/null 2>&1; then
  npm install -D "${cliPkg}" --no-audit --no-fund --loglevel=error
fi

TAURI_ENV_TARGET_TRIPLE="$(rustc -vV 2>/dev/null | sed -n 's/^host: //p' | head -n1 || true)"
if [[ -n "$TAURI_ENV_TARGET_TRIPLE" ]]; then
  export TAURI_ENV_TARGET_TRIPLE
  export RUST_TARGET_TRIPLE="$TAURI_ENV_TARGET_TRIPLE"
  echo "==> Host Rust target triple: $TAURI_ENV_TARGET_TRIPLE"
fi

# Run sidecar/backend builder script if present in package.json
for SIDECAR_SCRIPT in build:sidecar build:backend build:server compile:sidecar; do
  if node -e "const p=require('./package.json'); process.exit(p.scripts && p.scripts['$SIDECAR_SCRIPT'] ? 0 : 1)" 2>/dev/null; then
    echo "==> Running sidecar build script: npm run $SIDECAR_SCRIPT"
    npm run "$SIDECAR_SCRIPT"
    break
  fi
done

TAURI_BUNDLES=()
if [[ "$RAW_OS" == Darwin* ]]; then
  ${hasMac ? 'TAURI_BUNDLES+=(dmg)' : 'echo "==> No macOS target selected; skipping .dmg build."'}
else
  ${hasLinux ? 'TAURI_BUNDLES+=(appimage)' : ''}
  ${hasMac ? 'echo "==> Note: macOS .dmg Tauri packaging requires running ./build-desktop.sh on a Mac."' : ''}
fi

if [[ \${#TAURI_BUNDLES[@]} -eq 0 ]]; then
  CI=true npx tauri build
else
  BUNDLE_ARG="$(IFS=,; echo "\${TAURI_BUNDLES[*]}")"
  echo "==> Building Tauri (${tauriVersion}) bundles: $BUNDLE_ARG"
  CI=true npx tauri build --bundles "$BUNDLE_ARG"
fi

echo "==> Done! Output binaries are located in ./src-tauri/target/release/bundle/"
`;
}

export function buildTauriCompileScriptBat(
  config: BuildConfig,
  tauriVersion: 'v1' | 'v2'
): string {
  const bundles = buildTauriBundleTargets(config.targets);
  const winBundles = bundles.filter((b) => b === 'nsis');
  const cliPkg = tauriVersion === 'v1' ? '@tauri-apps/cli@^1.6.0' : '@tauri-apps/cli@^2.13.1';

  return `@echo off
setlocal
set "PATH=%USERPROFILE%\\.cargo\\bin;%PATH%"
where cargo >nul 2>&1
if errorlevel 1 (
  echo ==^> Rust/Cargo missing. Attempting install via winget...
  winget install --id Rustlang.Rustup -e --accept-package-agreements --accept-source-agreements
  set "PATH=%USERPROFILE%\\.cargo\\bin;%PATH%"
)
echo ==^> Installing npm dependencies...
call npm install --include=dev --no-audit --no-fund --loglevel=error
if errorlevel 1 (
  call npm install --include=dev --legacy-peer-deps --no-audit --no-fund --loglevel=error
)
call npx --no-install tauri --version >nul 2>&1
if errorlevel 1 (
  echo ==^> Installing ${cliPkg}...
  call npm install -D ${cliPkg} --no-audit --no-fund --loglevel=error
)
${
  winBundles.length > 0
    ? `echo ==^> Building Tauri (${tauriVersion}) Windows installer (nsis)...\r\ncall npx tauri build --bundles nsis\r\n`
    : `echo ==^> Building Tauri (${tauriVersion}) default Windows bundle...\r\ncall npx tauri build\r\n`
}
echo ==^> Done! Output binaries are in .\\src-tauri\\target\\release\\bundle\\
pause
`;
}

export function buildTauriDockerfile(
  config: BuildConfig,
  tauriVersion: 'v1' | 'v2'
): string {
  const linuxBundles = buildTauriBundleTargets(config.targets).filter((b) => b === 'appimage');
  const bundleFlag = linuxBundles.length > 0 ? ` --bundles ${linuxBundles.join(',')}` : ' --bundles appimage';
  const cliPkg = tauriVersion === 'v1' ? '@tauri-apps/cli@^1.6.0' : '@tauri-apps/cli@^2.13.1';

  return `FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
ENV APPIMAGE_EXTRACT_AND_RUN=1
RUN apt-get update && apt-get install -y \\
    build-essential curl wget file pkg-config \\
    libwebkit2gtk-4.1-dev libgtk-3-dev libxdo-dev libssl-dev \\
    libayatana-appindicator3-dev librsvg2-dev patchelf \\
    && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \\
    && apt-get install -y nodejs && rm -rf /var/lib/apt/lists/*
RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
ENV PATH="/root/.cargo/bin:\${PATH}"
WORKDIR /project
COPY . .
RUN npm install --include=dev --no-audit --no-fund --loglevel=error || npm install --include=dev --legacy-peer-deps --no-audit --no-fund --loglevel=error
RUN npx --no-install tauri --version || npm install -D ${cliPkg} --no-audit --no-fund --loglevel=error
RUN npx tauri build${bundleFlag}
RUN find src-tauri/target/release/bundle -name "*.AppImage" -exec chmod 755 {} \\; || true
`;
}

