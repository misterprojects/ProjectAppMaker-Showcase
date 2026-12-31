import JSZip from 'jszip';
import { buildAfterPackScript } from './targetTemplates.ts';
import type { DeliverableFile } from '../src/shared/types.ts';

const PACKAGE_JSON = `{
  "name": "project-appmaker",
  "productName": "ProjectAppmaker",
  "version": "1.0.0",
  "description": "Cross-platform, self-contained ZIP-to-Desktop app builder for Project archives.",
  "main": "dist-electron/main.js",
  "private": true,
  "scripts": {
    "dev": "vite",
    "build": "npm run build:ui && npm run build:electron",
    "build:ui": "vite build",
    "build:electron": "tsc -p tsconfig.electron.json",
    "start": "electron .",
    "dist:linux": "npm run build && APPIMAGE_EXTRACT_AND_RUN=1 electron-builder --linux AppImage",
    "dist:win": "npm run build && electron-builder --win portable",
    "dist:mac": "npm run build && electron-builder --mac dmg",
    "dist:all": "npm run build && APPIMAGE_EXTRACT_AND_RUN=1 electron-builder --linux AppImage --win portable"
  },
  "dependencies": {
    "jpeg-js": "^0.4.4",
    "jszip": "^3.10.1",
    "lucide-react": "^0.546.0",
    "png2icons": "^2.0.1",
    "pngjs": "^7.0.0",
    "react": "^19.0.1",
    "react-dom": "^19.0.1"
  },
  "devDependencies": {
    "@tailwindcss/vite": "^4.1.0",
    "@types/node": "^22.14.0",
    "@types/pngjs": "^6.0.5",
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "@vitejs/plugin-react": "^4.3.4",
    "electron": "^45.8.2",
    "electron-builder": "^26.18.0",
    "tailwindcss": "^4.1.0",
    "typescript": "^5.7.3",
    "vite": "^6.2.0"
  },
  "build": {
    "appId": "com.project.appmaker",
    "productName": "ProjectAppmaker",
    "executableName": "project-appmaker",
    "copyright": "Copyright © 2026 ProjectAppmaker",
    "directories": {
      "output": "release",
      "buildResources": "build-resources"
    },
    "files": [
      "dist/**/*",
      "dist-electron/**/*",
      "package.json"
    ],
    "win": {
      "target": [
        { "target": "portable", "arch": ["x64", "arm64"] }
      ],
      "requestedExecutionLevel": "asInvoker",
      "verifyUpdateCodeSignature": false,
      "artifactName": "ProjectAppmaker-Portable.\${ext}"
    },
    "portable": {
      "artifactName": "ProjectAppmaker-Portable.exe"
    },
    "linux": {
      "target": ["AppImage"],
      "category": "Development",
      "artifactName": "ProjectAppmaker.\${ext}"
    },
    "mac": {
      "target": [
        { "target": "dmg", "arch": ["universal"] }
      ],
      "category": "public.app-category.developer-tools",
      "hardenedRuntime": false,
      "gatekeeperAssess": false,
      "artifactName": "ProjectAppmaker.\${ext}"
    },
    "dmg": {
      "title": "ProjectAppmaker"
    }
  }
}
`;

const TOOLCHAIN_MANAGER_TS = `import fs from 'fs';
import os from 'os';
import path from 'path';
import https from 'https';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { app } from 'electron';

const execFileAsync = promisify(execFile);

export interface HardwareProfile {
  cpuModel: string;
  cpuCores: number;
  totalMemoryGb: number;
  freeMemoryGb: number;
  osRelease: string;
  platform: string;
  arch: string;
  nodeTargetTuple: string;
  appImageArch: string;
}

export interface ToolchainStatus {
  toolchainDir: string;
  portableMode: boolean;
  isContainer: boolean;
  fuseAvailable: boolean;
  offline: boolean;
  hardware: HardwareProfile;
  nodeVersion: string;
  npmVersion: string;
  has7za: boolean;
  hasAppImageTool: boolean;
  hasMksquashfs: boolean;
  hasWine: boolean;
  electronVersion: string;
  electronBuilderVersion: string;
  envOverrides: Record<string, string>;
  updatedAt: string;
}

export interface BootstrapProgress {
  stage: string;
  detail: string;
  percent: number;
  offline?: boolean;
}

interface ToolchainManifest {
  hardwareSignature?: string;
  nodeVersion?: string;
  electronVersion?: string;
  electronBuilderVersion?: string;
  lastChecked?: string;
}

const NODE_LTS_FALLBACK = '22.14.0';
const ELECTRON_FALLBACK = '45.8.2';
const BUILDER_FALLBACK = '26.18.0';

export function detectHardware(): HardwareProfile {
  const cpus = os.cpus();
  const plat = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'darwin' : 'linux';
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  return {
    cpuModel: (cpus[0]?.model || 'Unknown Processor').trim(),
    cpuCores: Math.max(1, cpus.length),
    totalMemoryGb: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
    freeMemoryGb: Number((os.freemem() / 1024 ** 3).toFixed(1)),
    osRelease: os.release(),
    platform: process.platform,
    arch: process.arch,
    nodeTargetTuple: \`\${plat}-\${arch}\`,
    appImageArch: arch === 'arm64' ? 'aarch64' : 'x86_64',
  };
}

function isOutdated(installed: string | undefined, latest: string): boolean {
  if (!installed) return true;
  const a = installed.split('.').map((n) => parseInt(n, 10) || 0);
  const b = latest.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) < (b[i] || 0)) return true;
    if ((a[i] || 0) > (b[i] || 0)) return false;
  }
  return false;
}

export function isRunningInContainer(): boolean {
  if (fs.existsSync('/.dockerenv')) return true;
  if (process.env.container || process.env.DOCKER_CONTAINER || process.env.KUBERNETES_SERVICE_HOST) {
    return true;
  }
  try {
    const cgroup = fs.readFileSync('/proc/1/cgroup', 'utf8');
    return /docker|kubepods|containerd|lxc/i.test(cgroup);
  } catch {
    return false;
  }
}

export function isFuseAvailable(): boolean {
  if (process.platform !== 'linux') return false;
  try {
    return fs.existsSync('/dev/fuse');
  } catch {
    return false;
  }
}

export function resolveToolchainDir(): { dir: string; portableMode: boolean } {
  const portableBase =
    process.env.PORTABLE_EXECUTABLE_DIR ||
    (process.env.APPIMAGE ? path.dirname(process.env.APPIMAGE) : null);

  if (portableBase) {
    return {
      dir: path.join(portableBase, 'googleaistudio-appmaker-data', 'toolchain'),
      portableMode: true,
    };
  }

  return {
    dir: path.join(app.getPath('userData'), 'toolchain'),
    portableMode: false,
  };
}

function fetchJson<T>(url: string, timeoutMs = 4500): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: timeoutMs }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        fetchJson<T>(res.headers.location, timeoutMs).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(\`HTTP \${res.statusCode} for \${url}\`));
        return;
      }
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as T);
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Request timed out'));
    });
  });
}

function downloadFileWithProgress(
  url: string,
  destination: string,
  onPercent: (pct: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const req = https.get(url, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        downloadFileWithProgress(res.headers.location, destination, onPercent).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(\`Download failed (HTTP \${res.statusCode})\`));
        return;
      }

      const total = parseInt(res.headers['content-length'] || '0', 10);
      let received = 0;
      const out = fs.createWriteStream(destination);

      res.on('data', (chunk: Buffer) => {
        received += chunk.length;
        if (total > 0) {
          onPercent(Math.min(100, Math.round((received / total) * 100)));
        }
      });
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve()));
      out.on('error', (err) => {
        fs.rmSync(destination, { force: true });
        reject(err);
      });
    });
    req.on('error', reject);
  });
}

async function hasBinary(name: string, extraDirs: string[]): Promise<boolean> {
  for (const dir of extraDirs) {
    const candidate = path.join(dir, process.platform === 'win32' ? \`\${name}.exe\` : name);
    if (fs.existsSync(candidate)) return true;
  }
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    await execFileAsync(cmd, [name], { timeout: 2000 });
    return true;
  } catch {
    return false;
  }
}

export class ToolchainManager {
  private readonly dir: string;
  private readonly portableMode: boolean;
  private readonly binDir: string;
  private readonly manifestPath: string;

  constructor() {
    const resolved = resolveToolchainDir();
    this.dir = resolved.dir;
    this.portableMode = resolved.portableMode;
    this.binDir = path.join(this.dir, 'bin');
    this.manifestPath = path.join(this.dir, 'manifest.json');
  }

  public getToolchainPathEnv(): NodeJS.ProcessEnv {
    const nodeBin = path.join(this.dir, 'node', process.platform === 'win32' ? '' : 'bin');
    const paths = [this.binDir, nodeBin, process.env.PATH || ''].filter(Boolean);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: paths.join(path.delimiter),
      ELECTRON_CACHE: path.join(this.dir, 'cache', 'electron'),
      ELECTRON_BUILDER_CACHE: path.join(this.dir, 'cache', 'electron-builder'),
    };
    delete env.NODE_ENV;
    delete env.APP_ROOT;
    delete env.PORT;
    delete env.HOST;
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.npm_config_omit;
    delete env.npm_config_only;
    delete env.npm_config_production;
    delete env.NPM_CONFIG_OMIT;
    delete env.NPM_CONFIG_ONLY;
    delete env.NPM_CONFIG_PRODUCTION;
    if (isRunningInContainer() || !isFuseAvailable()) {
      env.APPIMAGE_EXTRACT_AND_RUN = '1';
      env.ELECTRON_DISABLE_SANDBOX = '1';
    }
    return env;
  }

  private readManifest(): ToolchainManifest {
    try {
      if (fs.existsSync(this.manifestPath)) {
        return JSON.parse(fs.readFileSync(this.manifestPath, 'utf8')) as ToolchainManifest;
      }
    } catch {
      // Regenerate manifest on next check
    }
    return {};
  }

  private writeManifest(manifest: ToolchainManifest): void {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.manifestPath, JSON.stringify(manifest, null, 2));
  }

  private async fetchLatestNodeLts(): Promise<string> {
    const releases = await fetchJson<{ version: string; lts: string | boolean }[]>(
      'https://nodejs.org/dist/index.json'
    );
    const lts = releases.find((r) => Boolean(r.lts));
    return lts ? lts.version.replace(/^v/, '') : NODE_LTS_FALLBACK;
  }

  private async ensureNodeBinary(
    targetVersion: string,
    onProgress: (p: BootstrapProgress) => void
  ): Promise<string> {
    const nodeDir = path.join(this.dir, 'node');
    const nodeExe =
      process.platform === 'win32'
        ? path.join(nodeDir, 'node.exe')
        : path.join(nodeDir, 'bin', 'node');

    const manifest = this.readManifest();
    if (fs.existsSync(nodeExe) && manifest.nodeVersion === targetVersion) {
      return targetVersion;
    }

    const plat =
      process.platform === 'win32'
        ? 'win'
        : process.platform === 'darwin'
          ? 'darwin'
          : 'linux';
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const ext = plat === 'win' ? 'zip' : 'tar.xz';
    const archiveName = \`node-v\${targetVersion}-\${plat}-\${arch}\`;
    const downloadUrl = \`https://nodejs.org/dist/v\${targetVersion}/\${archiveName}.\${ext}\`;
    const archivePath = path.join(os.tmpdir(), \`\${archiveName}.\${ext}\`);

    onProgress({
      stage: 'Downloading Node.js LTS',
      detail: \`Provisioning v\${targetVersion} (\${plat}-\${arch}) into isolated toolchain...\`,
      percent: 35,
    });

    await downloadFileWithProgress(downloadUrl, archivePath, (pct) => {
      onProgress({
        stage: 'Downloading Node.js LTS',
        detail: \`Downloading \${archiveName}.\${ext} (\${pct}%)\`,
        percent: 35 + Math.round(pct * 0.35),
      });
    });

    fs.rmSync(nodeDir, { recursive: true, force: true });
    fs.mkdirSync(nodeDir, { recursive: true });

    onProgress({
      stage: 'Extracting Runtime',
      detail: \`Unpacking Node.js v\${targetVersion}...\`,
      percent: 72,
    });

    if (plat === 'win') {
      await execFileAsync('powershell', [
        '-NoProfile',
        '-Command',
        \`Expand-Archive -Path "\${archivePath}" -DestinationPath "\${this.dir}" -Force; Move-Item "\${path.join(this.dir, archiveName)}" "\${nodeDir}" -Force\`,
      ]);
    } else {
      await execFileAsync('tar', ['-xf', archivePath, '-C', nodeDir, '--strip-components=1']);
    }

    fs.rmSync(archivePath, { force: true });
    this.writeManifest({ ...manifest, nodeVersion: targetVersion, lastChecked: new Date().toISOString() });
    return targetVersion;
  }

  private async ensureLinuxAppImageTool(onProgress: (p: BootstrapProgress) => void): Promise<void> {
    if (process.platform !== 'linux') return;
    const toolPath = path.join(this.binDir, 'appimagetool');
    if (fs.existsSync(toolPath)) return;

    const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
    const url = \`https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-\${arch}.AppImage\`;
    onProgress({
      stage: 'Provisioning AppImage Tooling',
      detail: \`Downloading appimagetool (\${arch})...\`,
      percent: 82,
    });
    await downloadFileWithProgress(url, toolPath, () => undefined);
    fs.chmodSync(toolPath, 0o755);
  }

  private async fetchLatestNpmVersion(pkgName: string, fallback: string): Promise<string> {
    try {
      const data = await fetchJson<{ version?: string }>(\`https://registry.npmjs.org/\${pkgName}/latest\`);
      return data?.version || fallback;
    } catch {
      return fallback;
    }
  }

  public async bootstrap(
    onProgress: (p: BootstrapProgress) => void,
    options: { forceUpdateCheck?: boolean } = {}
  ): Promise<ToolchainStatus> {
    fs.mkdirSync(this.binDir, { recursive: true });
    const hardware = detectHardware();
    const hardwareSignature = \`\${hardware.platform}-\${hardware.arch}-\${hardware.cpuCores}c-\${hardware.totalMemoryGb}gb\`;
    const container = isRunningInContainer();
    const fuseAvailable = isFuseAvailable();
    const manifest = this.readManifest();

    let offline = false;
    let targetNodeVersion = manifest.nodeVersion || NODE_LTS_FALLBACK;
    let targetElectronVersion = manifest.electronVersion || ELECTRON_FALLBACK;
    let targetBuilderVersion = manifest.electronBuilderVersion || BUILDER_FALLBACK;

    onProgress({
      stage: 'Checking Hardware & Environment',
      detail: \`\${hardware.cpuModel} (\${hardware.cpuCores} cores, \${hardware.totalMemoryGb} GB RAM) · \${hardware.nodeTargetTuple}\`,
      percent: 12,
    });

    try {
      const [latestNode, latestElectron, latestBuilder] = await Promise.all([
        this.fetchLatestNodeLts(),
        this.fetchLatestNpmVersion('electron', ELECTRON_FALLBACK),
        this.fetchLatestNpmVersion('electron-builder', BUILDER_FALLBACK),
      ]);
      targetNodeVersion = latestNode;
      targetElectronVersion = latestElectron;
      targetBuilderVersion = latestBuilder;
    } catch {
      offline = true;
      onProgress({
        stage: 'Offline Fallback Active',
        detail: 'Could not reach release servers. Using cached app-local toolchain.',
        percent: 25,
        offline: true,
      });
    }

    if (!offline) {
      const needsNodeUpdate =
        Boolean(options.forceUpdateCheck) ||
        isOutdated(manifest.nodeVersion, targetNodeVersion) ||
        manifest.hardwareSignature !== hardwareSignature;

      if (needsNodeUpdate) {
        try {
          await this.ensureNodeBinary(targetNodeVersion, onProgress);
        } catch {
          offline = true;
        }
      }

      if (process.platform === 'linux') {
        try {
          await this.ensureLinuxAppImageTool(onProgress);
        } catch {
          // Optional fallback if GitHub is unreachable
        }
      } else if (process.platform === 'darwin') {
        try {
          await execFileAsync('xcode-select', ['-p'], { timeout: 2000 });
        } catch {
          onProgress({
            stage: 'macOS Developer Tools',
            detail: 'Xcode Command Line Tools missing; launching installer (xcode-select --install)...',
            percent: 85,
          });
          execFileAsync('xcode-select', ['--install'], { timeout: 5000 }).catch(() => undefined);
        }
      }
    }

    this.writeManifest({
      hardwareSignature,
      nodeVersion: targetNodeVersion,
      electronVersion: targetElectronVersion,
      electronBuilderVersion: targetBuilderVersion,
      lastChecked: new Date().toISOString(),
    });

    const extraDirs = [this.binDir, path.join(this.dir, 'node', 'bin')];
    const [has7za, hasAppImageTool, hasMksquashfs, hasWine] = await Promise.all([
      hasBinary('7za', extraDirs),
      hasBinary('appimagetool', extraDirs),
      hasBinary('mksquashfs', extraDirs),
      hasBinary('wine', extraDirs),
    ]);

    const envOverrides: Record<string, string> = {};
    if (container || !fuseAvailable) {
      envOverrides.APPIMAGE_EXTRACT_AND_RUN = '1';
      envOverrides.ELECTRON_DISABLE_SANDBOX = '1';
    }

    onProgress({
      stage: 'Toolchain Ready',
      detail: \`\${hardware.nodeTargetTuple} · Node v\${targetNodeVersion} · electron-builder v\${targetBuilderVersion}\`,
      percent: 100,
      offline,
    });

    return {
      toolchainDir: this.dir,
      portableMode: this.portableMode,
      isContainer: container,
      fuseAvailable,
      offline,
      hardware,
      nodeVersion: targetNodeVersion,
      npmVersion: '10.x',
      has7za,
      hasAppImageTool,
      hasMksquashfs,
      hasWine,
      electronVersion: targetElectronVersion,
      electronBuilderVersion: targetBuilderVersion,
      envOverrides,
      updatedAt: new Date().toISOString(),
    };
  }
}
`;

const MAIN_TS = `import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import path from 'path';
import {
  ToolchainManager,
  isFuseAvailable,
  isRunningInContainer,
  type ToolchainStatus,
} from './toolchainManager';
import { runBuildPipeline, type DesktopBuildRequest } from './builderPipeline';

// Configure sandbox compatibility BEFORE app ready
const containerMode = isRunningInContainer();
const fuseReady = isFuseAvailable();

if (containerMode || !fuseReady) {
  app.commandLine.appendSwitch('no-sandbox');
  app.commandLine.appendSwitch('disable-dev-shm-usage');
  if (process.platform === 'linux') {
    process.env.APPIMAGE_EXTRACT_AND_RUN = '1';
  }
}

let mainWindow: BrowserWindow | null = null;
const toolchain = new ToolchainManager();
let cachedStatus: ToolchainStatus | null = null;

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: 'ProjectAppmaker',
    autoHideMenuBar: true,
    backgroundColor: '#F6F7F9',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: !containerMode,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('appmaker:bootstrap', async (_event, forceUpdateCheck?: boolean) => {
  cachedStatus = await toolchain.bootstrap(
    (progress) => {
      mainWindow?.webContents.send('appmaker:bootstrap-progress', progress);
    },
    { forceUpdateCheck: Boolean(forceUpdateCheck) }
  );
  return cachedStatus;
});

ipcMain.handle('appmaker:get-toolchain-status', () => cachedStatus);

ipcMain.handle('appmaker:select-zip', async () => {
  const result = await dialog.showOpenDialog({
    title: 'Select Project ZIP',
    properties: ['openFile'],
    filters: [{ name: 'ZIP Archives', extensions: ['zip'] }],
  });
  return result.canceled ? null : result.filePaths[0] || null;
});

ipcMain.handle('appmaker:select-icon', async () => {
  const result = await dialog.showOpenDialog({
    title: 'Select Target App Icon (PNG, JPG, or JPEG)',
    properties: ['openFile'],
    filters: [{ name: 'Images (PNG, JPG, JPEG)', extensions: ['png', 'jpg', 'jpeg'] }],
  });
  return result.canceled ? null : result.filePaths[0] || null;
});

ipcMain.handle('appmaker:select-output-dir', async () => {
  const result = await dialog.showOpenDialog({
    title: 'Choose Output Directory',
    properties: ['openDirectory', 'createDirectory'],
  });
  return result.canceled ? null : result.filePaths[0] || null;
});

ipcMain.handle('appmaker:build', async (_event, req: DesktopBuildRequest) => {
  return runBuildPipeline(req, toolchain, {
    onStep: (step) => mainWindow?.webContents.send('appmaker:build-step', step),
    onLog: (line) => mainWindow?.webContents.send('appmaker:build-log', line),
  });
});

ipcMain.handle('appmaker:reveal-in-folder', async (_event, targetPath: string) => {
  if (typeof targetPath === 'string' && targetPath.trim()) {
    shell.showItemInFolder(targetPath);
  }
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
`;

const PRELOAD_TS = `import { contextBridge, ipcRenderer } from 'electron';

export interface AppmakerBridge {
  bootstrap: (forceUpdateCheck?: boolean) => Promise<unknown>;
  getToolchainStatus: () => Promise<unknown>;
  selectZip: () => Promise<string | null>;
  selectIcon: () => Promise<string | null>;
  selectOutputDir: () => Promise<string | null>;
  startBuild: (request: unknown) => Promise<unknown>;
  revealInFolder: (targetPath: string) => Promise<void>;
  onBootstrapProgress: (cb: (progress: unknown) => void) => () => void;
  onBuildStep: (cb: (step: unknown) => void) => () => void;
  onBuildLog: (cb: (line: unknown) => void) => () => void;
}

const api: AppmakerBridge = {
  bootstrap: (forceUpdateCheck) => ipcRenderer.invoke('appmaker:bootstrap', forceUpdateCheck),
  getToolchainStatus: () => ipcRenderer.invoke('appmaker:get-toolchain-status'),
  selectZip: () => ipcRenderer.invoke('appmaker:select-zip'),
  selectIcon: () => ipcRenderer.invoke('appmaker:select-icon'),
  selectOutputDir: () => ipcRenderer.invoke('appmaker:select-output-dir'),
  startBuild: (request) => ipcRenderer.invoke('appmaker:build', request),
  revealInFolder: (targetPath) => ipcRenderer.invoke('appmaker:reveal-in-folder', targetPath),
  onBootstrapProgress: (cb) => {
    const handler = (_e: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on('appmaker:bootstrap-progress', handler);
    return () => ipcRenderer.removeListener('appmaker:bootstrap-progress', handler);
  },
  onBuildStep: (cb) => {
    const handler = (_e: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on('appmaker:build-step', handler);
    return () => ipcRenderer.removeListener('appmaker:build-step', handler);
  },
  onBuildLog: (cb) => {
    const handler = (_e: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on('appmaker:build-log', handler);
    return () => ipcRenderer.removeListener('appmaker:build-log', handler);
  },
};

contextBridge.exposeInMainWorld('appmaker', api);
`;

const ICON_CONVERTER_TS = `import fs from 'fs';
import path from 'path';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import png2icons from 'png2icons';

const LINUX_ICON_SIZES = [16, 32, 48, 64, 128, 256, 512];
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function centerCropAndResizeRgba(
  srcData: Uint8Array | Buffer,
  srcWidth: number,
  srcHeight: number,
  target: number
): Buffer {
  const cropSide = Math.min(srcWidth, srcHeight);
  const offsetX = Math.floor((srcWidth - cropSide) / 2);
  const offsetY = Math.floor((srcHeight - cropSide) / 2);
  const dst = new PNG({ width: target, height: target });

  if (cropSide < target) {
    const scale = cropSide > 1 ? (cropSide - 1) / Math.max(1, target - 1) : 0;
    for (let y = 0; y < target; y++) {
      const fy = y * scale;
      const y0 = Math.floor(fy);
      const y1 = Math.min(cropSide - 1, y0 + 1);
      const wy = fy - y0;
      for (let x = 0; x < target; x++) {
        const fx = x * scale;
        const x0 = Math.floor(fx);
        const x1 = Math.min(cropSide - 1, x0 + 1);
        const wx = fx - x0;

        const i00 = (srcWidth * (offsetY + y0) + (offsetX + x0)) * 4;
        const i10 = (srcWidth * (offsetY + y0) + (offsetX + x1)) * 4;
        const i01 = (srcWidth * (offsetY + y1) + (offsetX + x0)) * 4;
        const i11 = (srcWidth * (offsetY + y1) + (offsetX + x1)) * 4;

        const w00 = (1 - wx) * (1 - wy);
        const w10 = wx * (1 - wy);
        const w01 = (1 - wx) * wy;
        const w11 = wx * wy;
        const di = (target * y + x) * 4;
        const a00 = srcData[i00 + 3] / 255;
        const a10 = srcData[i10 + 3] / 255;
        const a01 = srcData[i01 + 3] / 255;
        const a11 = srcData[i11 + 3] / 255;
        const alpha = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
        if (alpha > 0.001) {
          dst.data[di] = Math.min(255, Math.round((srcData[i00] * a00 * w00 + srcData[i10] * a10 * w10 + srcData[i01] * a01 * w01 + srcData[i11] * a11 * w11) / alpha));
          dst.data[di + 1] = Math.min(255, Math.round((srcData[i00 + 1] * a00 * w00 + srcData[i10 + 1] * a10 * w10 + srcData[i01 + 1] * a01 * w01 + srcData[i11 + 1] * a11 * w11) / alpha));
          dst.data[di + 2] = Math.min(255, Math.round((srcData[i00 + 2] * a00 * w00 + srcData[i10 + 2] * a10 * w10 + srcData[i01 + 2] * a01 * w01 + srcData[i11 + 2] * a11 * w11) / alpha));
          dst.data[di + 3] = Math.min(255, Math.round(alpha * 255));
        } else {
          dst.data[di] = dst.data[di + 1] = dst.data[di + 2] = dst.data[di + 3] = 0;
        }
      }
    }
    return PNG.sync.write(dst);
  }

  const ratio = cropSide / target;
  for (let y = 0; y < target; y++) {
    const sy0 = offsetY + Math.floor(y * ratio);
    const sy1 = Math.min(offsetY + cropSide - 1, offsetY + Math.floor((y + 1) * ratio));
    for (let x = 0; x < target; x++) {
      const sx0 = offsetX + Math.floor(x * ratio);
      const sx1 = Math.min(offsetX + cropSide - 1, offsetX + Math.floor((x + 1) * ratio));
      let r = 0, g = 0, b = 0, a = 0, count = 0;
      for (let sy = sy0; sy <= sy1; sy++) {
        for (let sx = sx0; sx <= sx1; sx++) {
          const si = (srcWidth * sy + sx) * 4;
          const alpha = srcData[si + 3];
          r += srcData[si] * (alpha / 255);
          g += srcData[si + 1] * (alpha / 255);
          b += srcData[si + 2] * (alpha / 255);
          a += alpha;
          count++;
        }
      }
      const di = (target * y + x) * 4;
      const avgA = count > 0 ? a / count : 0;
      if (avgA > 0) {
        const factor = 255 / avgA;
        dst.data[di] = Math.min(255, Math.round((r / count) * factor));
        dst.data[di + 1] = Math.min(255, Math.round((g / count) * factor));
        dst.data[di + 2] = Math.min(255, Math.round((b / count) * factor));
        dst.data[di + 3] = Math.round(avgA);
      } else {
        dst.data[di] = dst.data[di + 1] = dst.data[di + 2] = dst.data[di + 3] = 0;
      }
    }
  }
  return PNG.sync.write(dst);
}

export function convertAppIcons(iconPath: string, workDir: string): void {
  const raw = fs.readFileSync(iconPath);
  const isPng = raw.length >= 24 && raw.subarray(0, 8).equals(PNG_SIGNATURE);
  const isJpeg = raw.length >= 4 && raw[0] === 0xff && raw[1] === 0xd8 && raw[2] === 0xff;
  let width = 0;
  let height = 0;
  let rgbaData: Uint8Array | Buffer;

  if (isPng) {
    const parsed = PNG.sync.read(raw);
    width = parsed.width;
    height = parsed.height;
    rgbaData = parsed.data;
  } else if (isJpeg) {
    const decoded = jpeg.decode(raw, { useTArray: true, formatAsRGBA: true });
    width = decoded.width;
    height = decoded.height;
    rgbaData = decoded.data;
  } else {
    throw new Error('Icon must be a valid .png, .jpg, or .jpeg image.');
  }

  if (width < 32 || height < 32) {
    throw new Error(\`Icon is too small (\${width}x\${height}px). Minimum 32x32px required.\`);
  }

  const outDir = path.join(workDir, 'build-resources');
  const iconsDir = path.join(outDir, 'icons');
  fs.mkdirSync(iconsDir, { recursive: true });

  const base512 =
    isPng && width === 512 && height === 512
      ? raw
      : centerCropAndResizeRgba(rgbaData, width, height, 512);

  const ico = png2icons.createICO(base512, png2icons.BILINEAR, 0, true, true);
  if (ico) fs.writeFileSync(path.join(outDir, 'icon.ico'), ico);

  const icns = png2icons.createICNS(base512, png2icons.BILINEAR, 0);
  if (icns) fs.writeFileSync(path.join(outDir, 'icon.icns'), icns);

  for (const size of LINUX_ICON_SIZES) {
    const buf = size === 512 ? base512 : centerCropAndResizeRgba(rgbaData, width, height, size);
    fs.writeFileSync(path.join(iconsDir, \`\${size}x\${size}.png\`), buf);
  }
}
`;

const BUILDER_PIPELINE_TS = `import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import JSZip from 'jszip';
import { convertAppIcons } from './iconConverter';
import type { ToolchainManager } from './toolchainManager';

const AFTER_PACK_CJS = ${JSON.stringify(buildAfterPackScript())};

export type TargetId = 'linux-appimage' | 'win-portable' | 'mac-dmg';

export interface DesktopBuildRequest {
  zipPath: string;
  iconPngPath: string;
  outputDir: string;
  appName: string;
  appSlug: string;
  startupWmClass: string;
  targets: TargetId[];
  linuxCategory: string;
  includeDesktopHelper: boolean;
}

export interface PipelineCallbacks {
  onStep: (step: { id: string; state: 'active' | 'done' | 'error'; detail?: string }) => void;
  onLog: (entry: { level: 'info' | 'command' | 'warn' | 'error'; message: string }) => void;
}

function runCommand(
  cmd: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  onLog: PipelineCallbacks['onLog']
): Promise<number> {
  return new Promise((resolve, reject) => {
    onLog({ level: 'command', message: \`$ \${cmd} \${args.join(' ')}\` });
    const child = spawn(cmd, args, { cwd, env, shell: false });
    child.stdout.on('data', (d) => onLog({ level: 'info', message: d.toString().trimEnd() }));
    child.stderr.on('data', (d) => onLog({ level: 'warn', message: d.toString().trimEnd() }));
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });
}

function safeExtractPath(destRoot: string, entryName: string): string | null {
  const normalized = entryName.replace(/\\\\/g, '/');
  if (normalized.startsWith('/') || normalized.includes('..') || /^[a-zA-Z]:/.test(normalized)) {
    return null;
  }
  const resolved = path.resolve(destRoot, normalized);
  if (!resolved.startsWith(destRoot + path.sep)) return null;
  return resolved;
}

export async function runBuildPipeline(
  req: DesktopBuildRequest,
  toolchain: ToolchainManager,
  cb: PipelineCallbacks
): Promise<{ outputDir: string; artifacts: string[] }> {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'googleaistudio-appmaker-'));
  const env = toolchain.getToolchainPathEnv();

  try {
    // 1. Extract & unwrap ZIP
    cb.onStep({ id: 'extract', state: 'active', detail: 'Extracting archive...' });
    const zipData = fs.readFileSync(req.zipPath);
    const zip = await JSZip.loadAsync(zipData);

    const fileEntries = Object.entries(zip.files).filter(([, f]) => !f.dir);
    const topSegments = new Set(fileEntries.map(([name]) => name.split('/')[0]));
    const unwrapPrefix = topSegments.size === 1 && fileEntries.every(([n]) => n.includes('/'))
      ? \`\${Array.from(topSegments)[0]}/\`
      : '';

    for (const [rawName, fileObj] of fileEntries) {
      const stripped = unwrapPrefix && rawName.startsWith(unwrapPrefix)
        ? rawName.slice(unwrapPrefix.length)
        : rawName;
      const outPath = safeExtractPath(workDir, stripped);
      if (!outPath) continue;
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, await fileObj.async('nodebuffer'));
    }
    cb.onStep({ id: 'extract', state: 'done' });

    // 2. Inspect framework & patch Vite base path
    cb.onStep({ id: 'inspect', state: 'active', detail: 'Inspecting project...' });
    const pkgPath = path.join(workDir, 'package.json');
    const pkg = fs.existsSync(pkgPath)
      ? JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
      : { name: req.appSlug, version: '1.0.0', scripts: {} };

    const isVite = Boolean(
      pkg.dependencies?.vite ||
      pkg.devDependencies?.vite ||
      fs.existsSync(path.join(workDir, 'vite.config.ts')) ||
      fs.existsSync(path.join(workDir, 'vite.config.js'))
    );
    const isCra = Boolean(pkg.dependencies?.['react-scripts']);
    const outputSubDir = isVite ? 'dist' : isCra ? 'build' : '.';

    for (const cfg of ['vite.config.ts', 'vite.config.js', 'vite.config.mjs']) {
      const full = path.join(workDir, cfg);
      if (fs.existsSync(full)) {
        const src = fs.readFileSync(full, 'utf8');
        if (!/base\\s*:\\s*['"]\\.\\/['"]/.test(src)) {
          const patched = src.replace(/(defineConfig\\s*\\(\\s*\\{)/, "$1\\n  base: './',");
          fs.writeFileSync(full, patched);
          cb.onLog({ level: 'info', message: \`Patched \${cfg} with base: './' for file:// resolution\` });
        }
      }
    }
    cb.onStep({ id: 'inspect', state: 'done' });

    // 3. Convert icons
    cb.onStep({ id: 'icons', state: 'active', detail: 'Converting .ico, .icns & Linux PNGs...' });
    convertAppIcons(req.iconPngPath, workDir);
    cb.onStep({ id: 'icons', state: 'done' });

    // 4. Inject Electron wrapper & build targets
    cb.onStep({ id: 'inject', state: 'active', detail: 'Injecting Electron wrapper...' });
    const indexTarget = outputSubDir === '.' ? 'index.html' : \`\${outputSubDir}/index.html\`;
    fs.writeFileSync(
      path.join(workDir, 'electron-main.cjs'),
      \`const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
if (fs.existsSync('/.dockerenv') || !fs.existsSync('/dev/fuse')) {
  app.commandLine.appendSwitch('no-sandbox');
}
app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    title: \${JSON.stringify(req.appName)},
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  });
  win.loadFile(path.join(__dirname, \${JSON.stringify(indexTarget)}));
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
\`
    );

    fs.writeFileSync(path.join(workDir, 'after-pack.cjs'), AFTER_PACK_CJS);

    if (!pkg.description) pkg.description = \`\${req.appName} packaged with ProjectAppmaker\`;
    if (!pkg.author) pkg.author = req.appName;
    pkg.main = 'electron-main.cjs';
    pkg.devDependencies = {
      ...(pkg.devDependencies || {}),
      electron: '^45.8.2',
      'electron-builder': '^26.18.0',
    };
    pkg.build = {
      appId: \`com.googleaistudio.\${req.appSlug.replace(/[^a-z0-9]/g, '')}\`,
      productName: req.appName,
      directories: { output: 'release', buildResources: 'build-resources' },
      afterPack: './after-pack.cjs',
      linux: {
        target: ['AppImage'],
        category: req.linuxCategory,
        icon: 'build-resources/icons',
      },
      win: {
        icon: 'build-resources/icon.ico',
        requestedExecutionLevel: 'asInvoker',
        verifyUpdateCodeSignature: false,
      },
      mac: {
        target: ['dmg'],
        icon: 'build-resources/icon.icns',
        hardenedRuntime: false,
        gatekeeperAssess: false,
      },
    };
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
    cb.onStep({ id: 'inject', state: 'done' });

    // 5. Install dependencies & run electron-builder
    cb.onStep({ id: 'package', state: 'active', detail: 'Installing & packaging...' });
    let code = await runCommand(
      'npm',
      ['install', '--include=dev', '--no-audit', '--no-fund', '--loglevel=error'],
      workDir,
      env,
      cb.onLog
    );
    if (code !== 0) {
      cb.onLog({ level: 'warn', message: 'Retrying npm install with --legacy-peer-deps...' });
      code = await runCommand(
        'npm',
        ['install', '--include=dev', '--legacy-peer-deps', '--no-audit', '--no-fund', '--loglevel=error'],
        workDir,
        env,
        cb.onLog
      );
      if (code !== 0) throw new Error('npm install failed.');
    }

    if (pkg.scripts?.build) {
      const buildCode = await runCommand('npm', ['run', 'build'], workDir, env, cb.onLog);
      if (buildCode !== 0) throw new Error('Web project build failed.');
    }

    const flags: string[] = [];
    if (req.targets.includes('linux-appimage')) flags.push('--linux', 'AppImage');
    const winT: string[] = [];
    if (req.targets.includes('win-portable')) winT.push('portable');
    if (winT.length) flags.push('--win', ...winT);
    if (req.targets.includes('mac-dmg')) flags.push('--mac', 'dmg');

    const ebCode = await runCommand('npx', ['electron-builder', ...flags], workDir, env, cb.onLog);
    if (ebCode !== 0) throw new Error('electron-builder packaging failed.');

    fs.mkdirSync(req.outputDir, { recursive: true });
    const releaseDir = path.join(workDir, 'release');
    const artifacts: string[] = [];

    for (const file of fs.readdirSync(releaseDir)) {
      if (!/\\.(AppImage|exe|dmg)$/i.test(file)) continue;
      const src = path.join(releaseDir, file);
      const dst = path.join(req.outputDir, file);
      fs.copyFileSync(src, dst);
      if (file.endsWith('.AppImage')) {
        fs.chmodSync(dst, 0o755);
      }
      artifacts.push(dst);
    }

    cb.onStep({ id: 'package', state: 'done', detail: \`Created \${artifacts.length} binary artifact(s)\` });
    return { outputDir: req.outputDir, artifacts };
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 });
    } catch {
      // Ignore transient Windows file locks on temporary build directory
    }
  }
}
`;

const APP_TSX = `import { useEffect, useState } from 'react';

declare global {
  interface Window {
    appmaker: {
      bootstrap: (forceUpdate?: boolean) => Promise<any>;
      selectZip: () => Promise<string | null>;
      selectIcon: () => Promise<string | null>;
      selectOutputDir: () => Promise<string | null>;
      startBuild: (req: any) => Promise<{ outputDir: string; artifacts: string[] }>;
      revealInFolder: (targetPath: string) => Promise<void>;
      onBootstrapProgress: (cb: (p: any) => void) => () => void;
      onBuildLog: (cb: (entry: any) => void) => () => void;
    };
  }
}

export default function App() {
  const [status, setStatus] = useState<any>(null);
  const [progress, setProgress] = useState({ stage: 'Starting up...', percent: 5 });
  const [zipPath, setZipPath] = useState<string | null>(null);
  const [iconPath, setIconPath] = useState<string | null>(null);
  const [appName, setAppName] = useState('My AI Studio App');
  const [logs, setLogs] = useState<string[]>([]);
  const [outputDir, setOutputDir] = useState<string | null>(null);

  useEffect(() => {
    const offProg = window.appmaker.onBootstrapProgress((p) => setProgress(p));
    const offLog = window.appmaker.onBuildLog((entry) =>
      setLogs((prev) => [...prev, entry.message])
    );
    window.appmaker.bootstrap(false).then(setStatus);
    return () => {
      offProg();
      offLog();
    };
  }, []);

  if (!status) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-[#F6F7F9] p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-8">
          <h1 className="text-xl font-semibold text-slate-900">ProjectAppmaker</h1>
          <p className="text-sm text-slate-600 mt-2">{progress.stage}</p>
          <div className="h-2 bg-slate-100 rounded-full mt-4 overflow-hidden">
            <div
              className="h-full bg-[#1A56DB] transition-all"
              style={{ width: \`\${progress.percent}%\` }}
            />
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[#F6F7F9] p-8 max-w-4xl mx-auto">
      <header className="flex items-center justify-between pb-6 border-b border-slate-200">
        <h1 className="text-xl font-semibold text-slate-900">ProjectAppmaker</h1>
      </header>
      <p className="text-xs text-slate-600 mt-3">
        Node v{status.nodeVersion} · AppImage/Builder Ready
      </p>
      <div className="mt-6 space-y-4">
        <button
          onClick={async () => setZipPath(await window.appmaker.selectZip())}
          className="w-full py-10 border-2 border-dashed border-slate-300 rounded-xl bg-white text-sm text-slate-700"
        >
          {zipPath || 'Select exported Project .zip'}
        </button>
        <input
          value={appName}
          onChange={(e) => setAppName(e.target.value)}
          className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-sm"
          placeholder="Target App Name"
        />
        <button
          onClick={async () => setIconPath(await window.appmaker.selectIcon())}
          className="px-4 py-2 bg-white border border-slate-300 rounded-lg text-sm"
        >
          {iconPath || 'Choose Icon (PNG / JPG / JPEG)'}
        </button>
        <button
          disabled={!zipPath || !iconPath}
          onClick={async () => {
            const dest = await window.appmaker.selectOutputDir();
            if (!dest) return;
            const slug = appName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
            const res = await window.appmaker.startBuild({
              zipPath,
              iconPngPath: iconPath,
              outputDir: dest,
              appName,
              appSlug: slug,
              startupWmClass: slug.replace(/(^|-)(\\w)/g, (_, __, c) => c.toUpperCase()),
              targets: ['linux-appimage'],
              linuxCategory: 'Utility',
              includeDesktopHelper: true,
            });
            setOutputDir(res.artifacts[0] || res.outputDir);
          }}
          className="px-5 py-2.5 bg-[#1A56DB] text-white rounded-lg text-sm font-medium disabled:opacity-50"
        >
          Build Desktop App
        </button>
        {outputDir && (
          <button
            onClick={() => window.appmaker.revealInFolder(outputDir)}
            className="ml-3 px-4 py-2.5 bg-white border border-slate-300 rounded-lg text-sm"
          >
            Reveal in Folder
          </button>
        )}
        {logs.length > 0 && (
          <pre className="bg-slate-900 text-slate-100 p-4 rounded-xl text-xs max-h-64 overflow-auto">
            {logs.join('\\n')}
          </pre>
        )}
      </div>
    </main>
  );
}
`;

const DOCKERFILE = `# Multi-stage Dockerfile for ProjectAppmaker
# Supports headless Linux .AppImage + Windows .exe batch builds and optional browser noVNC GUI

FROM electronuserland/builder:wine AS base

ENV DEBIAN_FRONTEND=noninteractive
ENV APPIMAGE_EXTRACT_AND_RUN=1
ENV ELECTRON_DISABLE_SANDBOX=1
ENV TOOLCHAIN_DIR=/toolchain

# Install lightweight X11 + noVNC dependencies for optional browser GUI access
RUN apt-get update && apt-get install -y --no-install-recommends \\
    xvfb \\
    x11vnc \\
    fluxbox \\
    novnc \\
    websockify \\
    libfuse2 \\
    squashfs-tools \\
    p7zip-full \\
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json ./
RUN npm install --no-audit --no-fund --loglevel=error || npm install --legacy-peer-deps --no-audit --no-fund --loglevel=error

FROM base AS builder
COPY . .
RUN npm run build

FROM base AS runtime
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-electron ./dist-electron

# Persistent volumes for input ZIPs, output binaries, and cached toolchain
VOLUME ["/input", "/output", "/toolchain"]

EXPOSE 6080

CMD ["sh", "-c", "Xvfb :99 -screen 0 1280x800x24 & fluxbox -display :99 & x11vnc -display :99 -forever -nopw -shared & websockify --web=/usr/share/novnc/ 6080 localhost:5900 & DISPLAY=:99 npx electron --no-sandbox ."]
`;

const DOCKER_COMPOSE = `services:
  googleaistudio-appmaker:
    build:
      context: .
      dockerfile: Dockerfile
    container_name: googleaistudio-appmaker
    environment:
      - APPIMAGE_EXTRACT_AND_RUN=1
      - ELECTRON_DISABLE_SANDBOX=1
      - TOOLCHAIN_DIR=/toolchain
    volumes:
      - ./input:/input
      - ./output:/output
      - appmaker-toolchain:/toolchain
    ports:
      - "6080:6080" # Browser noVNC desktop access at http://localhost:6080/vnc.html
    restart: unless-stopped

volumes:
  appmaker-toolchain:
`;

const README_MD = `# ProjectAppmaker

Cross-platform, self-contained ZIP-to-Desktop builder that converts exported Project \`.zip\` archives into standalone desktop executables (\`.exe\`, \`.dmg\`, and \`.AppImage\`).

## Package Identifiers
- Product Name: \`ProjectAppmaker\`
- Package ID: \`com.project.appmaker\`
- Binary Slug: \`project-appmaker\`

## Local Development
\`\`\`bash
npm install
npm run build
npm start
\`\`\`

## Portable Packaging Targets
\`\`\`bash
npm run dist:linux   # Outputs ProjectAppmaker.AppImage
npm run dist:win     # Outputs ProjectAppmaker-Portable.exe
npm run dist:mac     # Outputs universal ProjectAppmaker.dmg (macOS only)
\`\`\`

## Docker / Container Builds (Linux .AppImage + Windows .exe via Wine)
\`\`\`bash
docker compose up --build
\`\`\`
- Drop exported ZIPs into \`./input\`
- Retrieve compiled executables from \`./output\`
- Cached runtimes persist inside the \`appmaker-toolchain\` volume
- Open \`http://localhost:6080/vnc.html\` to interact with the GUI inside your browser via noVNC
- Runs cleanly without \`--privileged\` because \`APPIMAGE_EXTRACT_AND_RUN=1\` and \`--no-sandbox\` are enabled automatically.
`;

const START_SH = `#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

RAW_OS="$(uname -s 2>/dev/null || echo Unknown)"
case "$RAW_OS" in
  Darwin*) HOST_OS="macos" ;;
  Linux*)
    HOST_OS="linux"
    if [[ -f "/.dockerenv" ]] || [[ ! -e "/dev/fuse" ]]; then
      export APPIMAGE_EXTRACT_AND_RUN=1
      export ELECTRON_DISABLE_SANDBOX=1
    fi
    ;;
  MINGW*|MSYS*|CYGWIN*) HOST_OS="windows" ;;
  *) HOST_OS="unknown" ;;
esac

NPM_BIN="$(command -v npm || command -v npm.cmd || true)"
NPX_BIN="$(command -v npx || command -v npx.cmd || true)"

if [[ -z "$NPM_BIN" ]]; then
  echo "Error: Node.js and npm are required to launch ProjectAppmaker ($HOST_OS)." >&2
  exit 1
fi

if [[ "$HOST_OS" == "macos" ]] && command -v xcode-select >/dev/null 2>&1; then
  if ! xcode-select -p >/dev/null 2>&1; then
    echo "==> Xcode Command Line Tools not found; launching installer (xcode-select --install)..."
    xcode-select --install >/dev/null 2>&1 || true
  fi
fi

if [[ ! -d "$SCRIPT_DIR/node_modules" ]]; then
  "$NPM_BIN" install || "$NPM_BIN" install --legacy-peer-deps
fi

"$NPM_BIN" run build
if [[ "$HOST_OS" == "linux" ]] && { [[ -f "/.dockerenv" ]] || [[ ! -e "/dev/fuse" ]]; }; then
  exec "$NPX_BIN" electron --no-sandbox .
fi
exec "$NPX_BIN" electron .
`;

const START_BAT = `@echo off
setlocal EnableExtensions

cd /d "%~dp0"
set "SCRIPT_DIR=%cd%"

set "PS_BIN=%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"
if not exist "%PS_BIN%" set "PS_BIN=powershell"

call :refresh_path

set "NODE_MIN_MAJOR=20"
call :check_node_version
if "%NODE_OK%"=="1" goto node_ready

where winget >nul 2>&1
if errorlevel 1 goto install_node_msi
if "%NODE_FOUND%"=="1" (
  echo ==^> Upgrading outdated Node.js ^(%NODE_VER%^) to latest LTS via winget...
  winget upgrade --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements --silent
) else (
  echo ==^> Node.js missing; installing latest LTS via winget...
  winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements --silent
)
call :refresh_path
call :check_node_version
if "%NODE_OK%"=="1" goto node_ready

:install_node_msi
echo ==^> Downloading official Node.js LTS installer from https://nodejs.org...
"%PS_BIN%" -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }; $releases = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -TimeoutSec 30; $lts = $releases | Where-Object { $_.lts -ne $false } | Select-Object -First 1; if (-not $lts) { throw 'Could not resolve latest Node.js LTS release.' }; $ver = $lts.version; $url = 'https://nodejs.org/dist/' + $ver + '/node-' + $ver + '-' + $arch + '.msi'; $out = Join-Path $env:TEMP ('node-' + $ver + '-' + $arch + '.msi'); Write-Host ('==> Downloading ' + $url); Invoke-WebRequest -Uri $url -OutFile $out -UseBasicParsing; Write-Host '==> Running Node.js installer (approve UAC prompt if shown)...'; $q = [char]34; $p = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', ($q + $out + $q), '/passive', '/norestart') -Wait -PassThru; Remove-Item -Force $out -ErrorAction SilentlyContinue; if ($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) { throw ('msiexec exited with code ' + $p.ExitCode) }"
if errorlevel 1 (
  echo Error: Could not install Node.js LTS automatically. Install from https://nodejs.org and re-run start.bat. 1>&2
  pause
  exit /b 1
)
call :refresh_path
call :check_node_version
if not "%NODE_OK%"=="1" (
  echo Error: Node.js v%NODE_MIN_MAJOR%+ is required. Install from https://nodejs.org and re-run start.bat. 1>&2
  pause
  exit /b 1
)

:node_ready
call :resolve_npm_bins
if not defined NPM_BIN (
  echo Error: npm was not found even after installing Node.js. 1>&2
  echo Reinstall Node.js LTS from https://nodejs.org and re-run start.bat. 1>&2
  pause
  exit /b 1
)

set "NPM_VER="
set "NPM_MAJOR=0"
for /f "delims=" %%N in ('call "%NPM_BIN%" --version 2^>nul') do set "NPM_VER=%%N"
if not defined NPM_VER if defined NPM_CLI_JS if defined NODE_EXE (
  for /f "delims=" %%N in ('call "%NODE_EXE%" "%NPM_CLI_JS%" --version 2^>nul') do set "NPM_VER=%%N"
)
if not defined NPM_VER (
  echo ==^> Warning: Could not read npm version from "%NPM_BIN%".
  goto npm_ok
)
for /f "tokens=1 delims=." %%M in ("%NPM_VER%") do set "NPM_MAJOR=%%M"
if not defined NPM_MAJOR set "NPM_MAJOR=0"
if %NPM_MAJOR% LSS 10 (
  echo ==^> Upgrading outdated npm ^(%NPM_VER%^) to latest...
  call "%NPM_BIN%" install -g npm@latest --no-audit --no-fund --loglevel=error
  if errorlevel 1 echo ==^> Warning: Could not upgrade global npm ^(continuing with %NPM_VER%^).
)
:npm_ok

set "NEED_NPM_INSTALL=0"
if not exist "%SCRIPT_DIR%\\node_modules" set "NEED_NPM_INSTALL=1"
if "%NEED_NPM_INSTALL%"=="0" (
  "%PS_BIN%" -NoProfile -Command "if ((Test-Path 'package.json') -and ((-not (Test-Path 'node_modules\\.package-lock.json')) -or ((Get-Item 'package.json').LastWriteTimeUtc -gt (Get-Item 'node_modules\\.package-lock.json').LastWriteTimeUtc))) { exit 1 } else { exit 0 }" >nul 2>&1
  if errorlevel 1 set "NEED_NPM_INSTALL=1"
)
if "%NEED_NPM_INSTALL%"=="1" (
  echo ==^> Installing / updating project dependencies...
  call "%NPM_BIN%" install --include=dev --no-audit --no-fund --loglevel=error
  if errorlevel 1 (
    echo ==^> Retrying install with --legacy-peer-deps...
    call "%NPM_BIN%" install --include=dev --legacy-peer-deps --no-audit --no-fund --loglevel=error
    if errorlevel 1 (
      echo Error: Failed to install project dependencies. 1>&2
      pause
      exit /b 1
    )
  )
)

call "%NPM_BIN%" run build
if errorlevel 1 exit /b 1
call "%NPX_BIN%" electron .
exit /b %errorlevel%

:refresh_path
set "PATH_TMP=%TEMP%\\gaism_path_%RANDOM%.txt"
"%PS_BIN%" -NoProfile -Command "$m=[Environment]::GetEnvironmentVariable('Path','Machine'); $u=[Environment]::GetEnvironmentVariable('Path','User'); $pf=[Environment]::GetFolderPath('ProgramFiles'); $pf86=[Environment]::GetFolderPath('ProgramFilesX86'); $la=$env:LOCALAPPDATA; $up=$env:USERPROFILE; $all=(@((Join-Path $pf 'nodejs'),(Join-Path $pf86 'nodejs'),(Join-Path $la 'Programs\\nodejs'),(Join-Path $up 'scoop\\shims'),(Join-Path $env:ProgramData 'chocolatey\\bin'),$env:NVM_SYMLINK)+($m -split ';')+($u -split ';')+($env:PATH -split ';')) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique; [IO.File]::WriteAllText($env:PATH_TMP, ($all -join ';'))" >nul 2>&1
if exist "%PATH_TMP%" (
  for /f "usebackq delims=" %%P in ("%PATH_TMP%") do set "PATH=%%P"
  del /q "%PATH_TMP%" >nul 2>&1
)
exit /b 0

:check_node_version
set "NODE_FOUND=0"
set "NODE_OK=0"
set "NODE_EXE="
set "NODE_DIR="
set "NODE_VER="
set "NODE_MAJOR=0"
for /f "delims=" %%I in ('where node.exe 2^>nul') do (
  if not defined NODE_EXE if exist "%%~fI" (
    set "NODE_EXE=%%~fI"
    set "NODE_DIR=%%~dpI"
  )
)
if not defined NODE_EXE if exist "%ProgramFiles%\\nodejs\\node.exe" (
  set "NODE_EXE=%ProgramFiles%\\nodejs\\node.exe"
  set "NODE_DIR=%ProgramFiles%\\nodejs\\"
)
if not defined NODE_EXE exit /b 0
set "NODE_FOUND=1"
for /f "delims=" %%V in ('call "%NODE_EXE%" -v 2^>nul') do set "NODE_VER=%%V"
if not defined NODE_VER exit /b 0
for /f "tokens=1 delims=.vV" %%M in ("%NODE_VER%") do set "NODE_MAJOR=%%M"
if not defined NODE_MAJOR set "NODE_MAJOR=0"
if %NODE_MAJOR% GEQ %NODE_MIN_MAJOR% set "NODE_OK=1"
exit /b 0

:resolve_npm_bins
set "NPM_BIN="
set "NPX_BIN="
set "NPM_CLI_JS="
if defined NODE_DIR if exist "%NODE_DIR%node_modules\\npm\\bin\\npm-cli.js" set "NPM_CLI_JS=%NODE_DIR%node_modules\\npm\\bin\\npm-cli.js"
if defined NODE_DIR if exist "%NODE_DIR%npm.cmd" if exist "%NODE_DIR%node_modules\\npm\\bin\\npm-cli.js" set "NPM_BIN=%NODE_DIR%npm.cmd"
if defined NODE_DIR if exist "%NODE_DIR%npx.cmd" if exist "%NODE_DIR%node_modules\\npm\\bin\\npx-cli.js" set "NPX_BIN=%NODE_DIR%npx.cmd"
if not defined NPM_BIN (
  for /f "delims=" %%I in ('where npm.cmd 2^>nul') do (
    if not defined NPM_BIN if exist "%%~dpInode_modules\\npm\\bin\\npm-cli.js" (
      set "NPM_BIN=%%~fI"
      set "NPM_CLI_JS=%%~dpInode_modules\\npm\\bin\\npm-cli.js"
    )
  )
)
if not defined NPM_BIN if exist "%ProgramFiles%\\nodejs\\npm.cmd" if exist "%ProgramFiles%\\nodejs\\node_modules\\npm\\bin\\npm-cli.js" set "NPM_BIN=%ProgramFiles%\\nodejs\\npm.cmd"
if not defined NPM_CLI_JS if exist "%ProgramFiles%\\nodejs\\node_modules\\npm\\bin\\npm-cli.js" set "NPM_CLI_JS=%ProgramFiles%\\nodejs\\node_modules\\npm\\bin\\npm-cli.js"
if not defined NPX_BIN (
  for /f "delims=" %%I in ('where npx.cmd 2^>nul') do (
    if not defined NPX_BIN if exist "%%~dpInode_modules\\npm\\bin\\npx-cli.js" set "NPX_BIN=%%~fI"
  )
)
if not defined NPX_BIN if exist "%ProgramFiles%\\nodejs\\npx.cmd" if exist "%ProgramFiles%\\nodejs\\node_modules\\npm\\bin\\npx-cli.js" set "NPX_BIN=%ProgramFiles%\\nodejs\\npx.cmd"
if not defined NPM_BIN (
  for /f "delims=" %%I in ('where npm.cmd 2^>nul') do (
    if not defined NPM_BIN set "NPM_BIN=%%~fI"
  )
)
if not defined NPX_BIN (
  for /f "delims=" %%I in ('where npx.cmd 2^>nul') do (
    if not defined NPX_BIN set "NPX_BIN=%%~fI"
  )
)
exit /b 0
`;

export function getDeliverableFiles(): DeliverableFile[] {
  return [
    {
      path: 'start.sh',
      language: 'bash',
      category: 'config',
      description: 'Launcher script for macOS and Linux.',
      content: START_SH,
    },
    {
      path: 'start.bat',
      language: 'batch',
      category: 'config',
      description: 'Windows launcher script (Command Prompt / Explorer double-click).',
      content: START_BAT.replace(/\r?\n/g, '\r\n'),
    },
    {
      path: 'package.json',
      language: 'json',
      category: 'config',
      description: 'Electron & electron-builder configuration with portable targets for Windows, macOS, and Linux.',
      content: PACKAGE_JSON,
    },
    {
      path: 'electron/toolchainManager.ts',
      language: 'typescript',
      category: 'electron',
      description: 'App-local toolchain bootstrapper, LTS auto-updater with offline fallback, and container/FUSE detector.',
      content: TOOLCHAIN_MANAGER_TS,
    },
    {
      path: 'electron/main.ts',
      language: 'typescript',
      category: 'electron',
      description: 'Electron main process with secure IPC handlers, sandbox detection, and native file dialogs.',
      content: MAIN_TS,
    },
    {
      path: 'electron/preload.ts',
      language: 'typescript',
      category: 'electron',
      description: 'Typed contextBridge API exposing only vetted IPC methods to the renderer.',
      content: PRELOAD_TS,
    },
    {
      path: 'electron/iconConverter.ts',
      language: 'typescript',
      category: 'electron',
      description: 'Pure-JS png2icons & pngjs converter producing .ico, .icns, and 7 freedesktop PNG sizes.',
      content: ICON_CONVERTER_TS,
    },
    {
      path: 'electron/builderPipeline.ts',
      language: 'typescript',
      category: 'electron',
      description: 'End-to-end build pipeline with isolated temp workspace, Vite base patching, and AppImage chmod 755.',
      content: BUILDER_PIPELINE_TS,
    },
    {
      path: 'src/App.tsx',
      language: 'tsx',
      category: 'ui',
      description: 'Minimal Electron renderer UI wired to window.appmaker IPC bridge.',
      content: APP_TSX,
    },
    {
      path: 'Dockerfile',
      language: 'dockerfile',
      category: 'docker',
      description: 'Multi-stage electronuserland/builder:wine image with APPIMAGE_EXTRACT_AND_RUN=1 and noVNC.',
      content: DOCKERFILE,
    },
    {
      path: 'docker-compose.yml',
      language: 'yaml',
      category: 'docker',
      description: 'Volume mounts for /input, /output, and persistent /toolchain with browser GUI port 6080.',
      content: DOCKER_COMPOSE,
    },
    {
      path: 'README.md',
      language: 'markdown',
      category: 'docs',
      description: 'Build instructions for local portable packaging and Docker headless/noVNC runs.',
      content: README_MD,
    },
  ];
}

export async function buildDeliverableProjectZip(): Promise<Buffer> {
  const zip = new JSZip();
  const root = 'googleaistudio-appmaker/';
  for (const file of getDeliverableFiles()) {
    zip.file(
      `${root}${file.path}`,
      file.content,
      file.path.endsWith('.sh') ? { unixPermissions: '755' } : undefined
    );
  }
  // Minimal tsconfig for Electron main process compilation
  zip.file(
    `${root}tsconfig.electron.json`,
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'CommonJS',
          moduleResolution: 'node',
          outDir: 'dist-electron',
          rootDir: 'electron',
          strict: true,
          esModuleInterop: true,
          skipLibCheck: true,
        },
        include: ['electron/**/*.ts'],
      },
      null,
      2
    )
  );
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', platform: 'UNIX' });
}
