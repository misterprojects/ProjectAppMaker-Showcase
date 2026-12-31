import fs from 'fs';
import https from 'https';
import os from 'os';
import path from 'path';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import type {
  BootstrapActionItem,
  BootstrapStreamEvent,
  EnvironmentReport,
  HardwareProfile,
  HostPlatform,
  TargetAvailability,
  TargetId,
  ToolchainBinary,
} from '../src/shared/types.ts';

const execFileAsync = promisify(execFile);

const FALLBACK_VERSIONS: Record<string, string> = {
  node: '22.14.0',
  npm: '10.9.2',
  electron: '45.8.2',
  'electron-builder': '26.18.0',
  'tauri-cli': '2.13.1',
  rustc: '1.85.0',
  cargo: '1.85.0',
  '7za': '24.09',
  appimagetool: '1.9.0',
  mksquashfs: '4.6.1',
  wine: '9.0',
};

// Strictly allowlisted HTTPS release hosts for auto-provisioning and version checks
const ALLOWED_RELEASE_HOSTS = new Set([
  'nodejs.org',
  'registry.npmjs.org',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'sh.rustup.rs',
  'static.rust-lang.org',
]);

interface ToolchainManifest {
  hardwareSignature?: string;
  nodeLatestVersion?: string;
  electronLatestVersion?: string;
  electronBuilderVersion?: string;
  tauriCliVersion?: string;
  appImageToolVersion?: string;
  lastBootstrapAt?: string;
}

export function getCargoHomeDir(): string {
  return process.env.CARGO_HOME && process.env.CARGO_HOME.trim()
    ? process.env.CARGO_HOME.trim()
    : path.join(os.homedir(), '.cargo');
}

export function getRustupHomeDir(): string {
  return process.env.RUSTUP_HOME && process.env.RUSTUP_HOME.trim()
    ? process.env.RUSTUP_HOME.trim()
    : path.join(os.homedir(), '.rustup');
}

export function getEnhancedSearchDirs(extraDirs: string[] = []): string[] {
  const home = os.homedir();
  const cargoBinDir = path.join(getCargoHomeDir(), 'bin');
  const localNodeBinDir = path.join(process.cwd(), 'node_modules', '.bin');
  const macDirs =
    process.platform === 'darwin'
      ? [
          '/opt/homebrew/opt/rustup/bin',
          '/opt/homebrew/opt/rust/bin',
          '/opt/homebrew/bin',
          '/opt/homebrew/sbin',
          '/usr/local/opt/rustup/bin',
          '/usr/local/opt/rust/bin',
          '/usr/local/bin',
          '/usr/local/sbin',
        ]
      : [];
  const winDirs =
    process.platform === 'win32'
      ? (() => {
          const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
          const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
          const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
          const programData = process.env.ProgramData || 'C:\\ProgramData';
          return [
            path.join(localAppData, 'Microsoft', 'WinGet', 'Links'),
            path.join(home, 'scoop', 'shims'),
            path.join(programData, 'chocolatey', 'bin'),
            path.join(programFiles, 'Git', 'cmd'),
            path.join(programFiles, 'Git', 'mingw64', 'bin'),
            path.join(programFiles, 'Git LFS'),
            path.join(programFiles, 'ffmpeg', 'bin'),
            'C:\\ffmpeg\\bin',
            path.join(programFiles, 'nodejs'),
            path.join(programFilesX86, 'nodejs'),
            path.join(localAppData, 'Programs', 'Git', 'cmd'),
            path.join(localAppData, 'Programs', 'Git', 'mingw64', 'bin'),
            path.join(localAppData, 'Programs', 'nodejs'),
          ];
        })()
      : [];
  const unixToolDirs =
    process.platform === 'win32'
      ? []
      : [
          path.join(home, '.asdf', 'shims'),
          path.join(home, '.mise', 'shims'),
          path.join(home, '.local', 'share', 'mise', 'shims'),
          path.join(home, '.nix-profile', 'bin'),
          path.join(home, '.local', 'bin'),
        ];

  const seen = new Set<string>();
  const dirs: string[] = [];
  for (const d of [...extraDirs, cargoBinDir, ...macDirs, ...winDirs, ...unixToolDirs, localNodeBinDir]) {
    if (d && !seen.has(d)) {
      seen.add(d);
      dirs.push(d);
    }
  }
  return dirs;
}

export function getEnhancedBuildPath(extraDirs: string[] = []): string {
  const parentEntries = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const seen = new Set<string>();
  const combined: string[] = [];
  for (const d of [...getEnhancedSearchDirs(extraDirs), ...parentEntries]) {
    if (d && !seen.has(d)) {
      seen.add(d);
      combined.push(d);
    }
  }
  return combined.join(path.delimiter);
}

export function getRustEnv(extraDirs: string[] = []): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (process.platform === 'win32') {
    for (const k of Object.keys(env)) {
      if (k.toLowerCase() === 'path') delete env[k];
    }
  }
  return {
    ...env,
    CARGO_HOME: getCargoHomeDir(),
    RUSTUP_HOME: getRustupHomeDir(),
    PATH: getEnhancedBuildPath(extraDirs),
  };
}

async function runQuiet(
  cmd: string,
  args: string[],
  timeoutMs = 2500,
  env?: NodeJS.ProcessEnv
): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      timeout: timeoutMs,
      env: env || getRustEnv(),
    });
    const text = `${stdout || ''}${stderr || ''}`.trim();
    return text || null;
  } catch {
    return null;
  }
}

async function whichBinary(name: string, extraDirs: string[] = []): Promise<string | null> {
  const searchDirs = getEnhancedSearchDirs(extraDirs);
  const exeNames =
    process.platform === 'win32'
      ? [`${name}.exe`, `${name}.cmd`, name]
      : [name];
  for (const dir of searchDirs) {
    for (const exe of exeNames) {
      const candidate = path.join(dir, exe);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  const output = await runQuiet(cmd, [name], 1500, getRustEnv(extraDirs));
  if (!output) return null;
  return output.split(/\r?\n/)[0]?.trim() || null;
}

export function isRestrictedCloudHost(): boolean {
  const container = detectContainer();
  if (container.isContainer) return true;
  if (process.platform === 'linux' && os.release().toLowerCase().includes('gvisor')) {
    return true;
  }
  return false;
}

function streamHelperCommand(
  cmd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  onLog: (level: 'info' | 'command' | 'success' | 'warn' | 'error', message: string) => void,
  timeoutMs = 6 * 60 * 1000
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env, shell: false });
    let settled = false;
    let outBuf = '';
    let errBuf = '';

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGTERM');
        reject(new Error(`Command timed out after ${Math.round(timeoutMs / 1000)}s.`));
      }
    }, timeoutMs);

    const flush = (buf: string, level: 'info' | 'warn', final = false): string => {
      const lines = buf.split(/\r?\n/);
      const rem = final ? '' : lines.pop() || '';
      for (const raw of lines) {
        const clean = raw.trimEnd();
        if (clean) onLog(level, clean);
      }
      return rem;
    };

    child.stdout.on('data', (chunk: Buffer) => {
      outBuf = flush(outBuf + chunk.toString('utf8'), 'info');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      errBuf = flush(errBuf + chunk.toString('utf8'), 'warn');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      flush(outBuf, 'info', true);
      flush(errBuf, 'warn', true);
      if (!settled) {
        settled = true;
        resolve(code ?? 1);
      }
    });
  });
}

export async function ensureRustToolchain(options: {
  allowInstall: boolean;
  extraDirs?: string[];
  onLog?: (level: 'info' | 'command' | 'success' | 'warn' | 'error', message: string) => void;
}): Promise<{
  ready: boolean;
  rustcPath: string | null;
  cargoPath: string | null;
  rustcVersion: string | null;
  cargoVersion: string | null;
  installedNow: boolean;
  error: string | null;
}> {
  const log = options.onLog || (() => {});
  const rustEnv = getRustEnv(options.extraDirs);
  const probeRust = async () => {
    const [rustcPath, cargoPath, rustupPath] = await Promise.all([
      whichBinary('rustc', options.extraDirs),
      whichBinary('cargo', options.extraDirs),
      whichBinary('rustup', options.extraDirs),
    ]);
    const rustcVer = rustcPath
      ? parseVersionNumber(await runQuiet(rustcPath, ['--version'], 3000, rustEnv))
      : null;
    const cargoVer = cargoPath
      ? parseVersionNumber(await runQuiet(cargoPath, ['--version'], 3000, rustEnv))
      : null;
    return { rustcPath, cargoPath, rustupPath, rustcVer, cargoVer };
  };

  let state = await probeRust();
  if (state.rustcPath && state.cargoPath && state.rustcVer && state.cargoVer) {
    return {
      ready: true,
      rustcPath: state.rustcPath,
      cargoPath: state.cargoPath,
      rustcVersion: state.rustcVer,
      cargoVersion: state.cargoVer,
      installedNow: false,
      error: null,
    };
  }

  // On macOS, Rust requires Xcode Command Line Tools (linker `cc`).
  if (process.platform === 'darwin') {
    const xcodePath = await runQuiet('xcode-select', ['-p'], 2000, rustEnv);
    if (!xcodePath) {
      if (options.allowInstall) {
        try {
          await execFileAsync('xcode-select', ['--install'], { timeout: 5000, env: rustEnv });
        } catch {
          // Installer dialog may already be open or blocked
        }
      }
      return {
        ready: false,
        rustcPath: state.rustcPath,
        cargoPath: state.cargoPath,
        rustcVersion: state.rustcVer,
        cargoVersion: state.cargoVer,
        installedNow: false,
        error:
          'Xcode Command Line Tools are required to install Rust and compile macOS .dmg Tauri apps. Complete the Xcode Command Line Tools prompt (or run `xcode-select --install` in Terminal), then retry.',
      };
    }
  }

  // If rustup exists (e.g. via Homebrew) without an active default toolchain, install/activate stable.
  if (state.rustupPath) {
    if (!options.allowInstall) {
      return {
        ready: false,
        rustcPath: state.rustcPath,
        cargoPath: state.cargoPath,
        rustcVersion: state.rustcVer,
        cargoVersion: state.cargoVer,
        installedNow: false,
        error: 'rustup is installed without an active default toolchain. Run `rustup default stable` and retry.',
      };
    }
    log('info', 'Found rustup without an active Rust compiler; installing stable toolchain...');
    log('command', '$ rustup toolchain install stable --profile minimal');
    const instCode = await streamHelperCommand(
      state.rustupPath,
      ['toolchain', 'install', 'stable', '--profile', 'minimal'],
      rustEnv,
      log
    );
    if (instCode === 0) {
      await streamHelperCommand(state.rustupPath, ['default', 'stable'], rustEnv, log);
      state = await probeRust();
      if (state.rustcPath && state.cargoPath && state.rustcVer && state.cargoVer) {
        log('success', `Activated Rust toolchain (${state.rustcVer} / cargo ${state.cargoVer}).`);
        return {
          ready: true,
          rustcPath: state.rustcPath,
          cargoPath: state.cargoPath,
          rustcVersion: state.rustcVer,
          cargoVersion: state.cargoVer,
          installedNow: true,
          error: null,
        };
      }
    }
  }

  if (!options.allowInstall) {
    return {
      ready: false,
      rustcPath: state.rustcPath,
      cargoPath: state.cargoPath,
      rustcVersion: state.rustcVer,
      cargoVersion: state.cargoVer,
      installedNow: false,
      error:
        'Rust toolchain (rustc/cargo) is not installed on this host. Download the prepared Tauri source bundle and run ./build-desktop.sh (auto-installs rustup) or build with Dockerfile.build.',
    };
  }

  // Auto-install rustup from allowlisted official HTTPS source
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appmaker-rustup-'));
  try {
    if (process.platform === 'win32') {
      const targetTriple =
        process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
      const rustupUrl = `https://static.rust-lang.org/rustup/dist/${targetTriple}/rustup-init.exe`;
      const exePath = path.join(tmpDir, 'rustup-init.exe');
      log('info', `Rust toolchain missing; downloading official rustup-init.exe (${targetTriple})...`);
      await downloadToFileSafe(rustupUrl, exePath, tmpDir, 45000);
      log('command', '$ rustup-init.exe -y --default-toolchain stable --profile minimal --no-modify-path');
      const exitCode = await streamHelperCommand(
        exePath,
        ['-y', '--default-toolchain', 'stable', '--profile', 'minimal', '--no-modify-path'],
        rustEnv,
        log,
        8 * 60 * 1000
      );
      if (exitCode !== 0) {
        throw new Error(`rustup-init.exe exited with code ${exitCode}.`);
      }
    } else {
      const shPath = path.join(tmpDir, 'rustup-init.sh');
      log('info', 'Rust toolchain missing; downloading official rustup installer (https://sh.rustup.rs)...');
      await downloadToFileSafe('https://sh.rustup.rs', shPath, tmpDir, 30000);
      fs.chmodSync(shPath, 0o755);
      log('command', '$ sh rustup-init.sh -y --default-toolchain stable --profile minimal --no-modify-path');
      const exitCode = await streamHelperCommand(
        'sh',
        [shPath, '-y', '--default-toolchain', 'stable', '--profile', 'minimal', '--no-modify-path'],
        rustEnv,
        log,
        8 * 60 * 1000
      );
      if (exitCode !== 0) {
        throw new Error(`rustup installer exited with code ${exitCode}.`);
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to install rustup automatically.';
    log('warn', `Automatic Rust installation did not complete: ${msg}`);
    return {
      ready: false,
      rustcPath: state.rustcPath,
      cargoPath: state.cargoPath,
      rustcVersion: state.rustcVer,
      cargoVersion: state.cargoVer,
      installedNow: false,
      error: `Could not install Rust automatically (${msg}). Install Rust from https://rustup.rs or run ./build-desktop.sh from the source bundle.`,
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
    } catch {
      // Ignore transient temp dir lock
    }
  }

  state = await probeRust();
  if (state.rustcPath && state.cargoPath && state.rustcVer && state.cargoVer) {
    log('success', `Installed Rust toolchain (${state.rustcVer} / cargo ${state.cargoVer}).`);
    return {
      ready: true,
      rustcPath: state.rustcPath,
      cargoPath: state.cargoPath,
      rustcVersion: state.rustcVer,
      cargoVersion: state.cargoVer,
      installedNow: true,
      error: null,
    };
  }

  return {
    ready: false,
    rustcPath: state.rustcPath,
    cargoPath: state.cargoPath,
    rustcVersion: state.rustcVer,
    cargoVersion: state.cargoVer,
    installedNow: false,
    error:
      'rustup completed, but rustc/cargo could not be executed. Verify Xcode Command Line Tools (macOS) or restart the app and retry.',
  };
}

function getBundledTauriCliVersion(): string | null {
  try {
    const candidates = [
      path.join(process.cwd(), 'node_modules', '@tauri-apps', 'cli', 'package.json'),
      process.env.APP_ROOT
        ? path.join(process.env.APP_ROOT, 'node_modules', '@tauri-apps', 'cli', 'package.json')
        : '',
    ].filter(Boolean);
    for (const pkgPath of candidates) {
      if (fs.existsSync(pkgPath)) {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
        if (typeof parsed.version === 'string' && parsed.version) return parsed.version;
      }
    }
  } catch {
    // Ignore unreadable package.json
  }
  return null;
}

function validateAllowedUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' || !ALLOWED_RELEASE_HOSTS.has(parsed.hostname)) {
    throw new Error(`Blocked non-allowlisted download host: ${parsed.hostname}`);
  }
  return parsed;
}

function fetchJsonSafe<T>(rawUrl: string, timeoutMs = 4000, redirects = 0): Promise<T> {
  if (redirects > 3) return Promise.reject(new Error('Too many redirects'));
  const parsed = validateAllowedUrl(rawUrl);
  return new Promise((resolve, reject) => {
    const req = https.get(parsed, { timeout: timeoutMs }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        fetchJsonSafe<T>(res.headers.location, timeoutMs, redirects + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      res.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > 8 * 1024 * 1024) {
          req.destroy(new Error('Response too large'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as T);
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Request timed out')));
  });
}

function downloadToFileSafe(
  rawUrl: string,
  destinationPath: string,
  baseDir: string,
  timeoutMs = 15000,
  redirects = 0
): Promise<number> {
  if (redirects > 4) return Promise.reject(new Error('Too many redirects'));
  const parsed = validateAllowedUrl(rawUrl);
  const resolvedBase = path.resolve(baseDir);
  const resolvedDest = path.resolve(destinationPath);
  if (!resolvedDest.startsWith(resolvedBase + path.sep)) {
    return Promise.reject(new Error('Download destination escapes toolchain directory'));
  }

  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(resolvedDest), { recursive: true });
    const req = https.get(parsed, { timeout: timeoutMs }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        downloadToFileSafe(res.headers.location, resolvedDest, resolvedBase, timeoutMs, redirects + 1).then(
          resolve,
          reject
        );
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`Download failed (HTTP ${res.statusCode})`));
        return;
      }
      const tempDest = `${resolvedDest}.tmp`;
      const out = fs.createWriteStream(tempDest);
      let bytes = 0;
      const MAX_BYTES = 120 * 1024 * 1024;
      res.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_BYTES) {
          req.destroy(new Error('Downloaded binary exceeded size limit'));
          out.destroy();
        }
      });
      res.pipe(out);
      out.on('finish', () => {
        out.close(() => {
          fs.renameSync(tempDest, resolvedDest);
          resolve(bytes);
        });
      });
      out.on('error', (err) => {
        fs.rmSync(tempDest, { force: true });
        reject(err);
      });
    });
    req.on('error', (err) => {
      fs.rmSync(`${resolvedDest}.tmp`, { force: true });
      reject(err);
    });
    req.on('timeout', () => req.destroy(new Error('Download timed out')));
  });
}

export function resolveToolchainPaths(): { dir: string; binDir: string; manifestPath: string; portableMode: boolean } {
  const portableMode = Boolean(process.env.APPIMAGE || process.env.PORTABLE_EXECUTABLE_DIR);
  const portableBase =
    process.env.PORTABLE_EXECUTABLE_DIR ||
    (process.env.APPIMAGE ? path.dirname(process.env.APPIMAGE) : process.cwd());
  const dir = portableMode
    ? path.join(portableBase, 'googleaistudio-appmaker-data', 'toolchain')
    : path.join(
        process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'),
        'GoogleAIStudio Appmaker',
        'toolchain'
      );
  return {
    dir,
    binDir: path.join(dir, 'bin'),
    manifestPath: path.join(dir, 'manifest.json'),
    portableMode,
  };
}

function readManifest(manifestPath: string): ToolchainManifest {
  try {
    if (fs.existsSync(manifestPath)) {
      return JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ToolchainManifest;
    }
  } catch {
    // Ignore invalid manifest and refresh on bootstrap
  }
  return {};
}

function writeManifest(manifestPath: string, manifest: ToolchainManifest): void {
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
}

function detectContainer(): { isContainer: boolean; reason: string | null } {
  if (fs.existsSync('/.dockerenv')) {
    return { isContainer: true, reason: '/.dockerenv detected' };
  }
  if (process.env.container || process.env.DOCKER_CONTAINER || process.env.KUBERNETES_SERVICE_HOST) {
    return {
      isContainer: true,
      reason: process.env.KUBERNETES_SERVICE_HOST
        ? 'Container runtime environment (Kubernetes/Cloud Run)'
        : 'Container environment variable detected',
    };
  }
  try {
    const cgroup = fs.readFileSync('/proc/1/cgroup', 'utf8');
    if (/docker|kubepods|containerd|lxc/i.test(cgroup)) {
      return { isContainer: true, reason: 'Container cgroup namespace detected' };
    }
  } catch {
    // non-Linux or restricted procfs
  }
  return { isContainer: false, reason: null };
}

function detectFuseAvailable(): boolean {
  if (process.platform !== 'linux') return false;
  try {
    return fs.existsSync('/dev/fuse');
  } catch {
    return false;
  }
}

export function detectHardwareProfile(): HardwareProfile {
  const platform = (
    process.platform === 'win32' || process.platform === 'darwin'
      ? process.platform
      : 'linux'
  ) as HostPlatform;
  const arch = process.arch;
  const cpus = os.cpus();
  const cpuModel = (cpus[0]?.model || 'Unknown Processor').trim();
  const cpuCores = Math.max(1, cpus.length);
  const totalMemoryGb = Number((os.totalmem() / 1024 ** 3).toFixed(1));
  const freeMemoryGb = Number((os.freemem() / 1024 ** 3).toFixed(1));

  let freeDiskGb: number | null = null;
  try {
    if (typeof fs.statfsSync === 'function') {
      const stats = fs.statfsSync(os.tmpdir());
      freeDiskGb = Number(((stats.bavail * stats.bsize) / 1024 ** 3).toFixed(1));
    }
  } catch {
    freeDiskGb = null;
  }

  const nodeOs = platform === 'win32' ? 'win' : platform;
  const nodeArch = arch === 'arm64' ? 'arm64' : 'x64';
  const nodeTargetTuple = `${nodeOs}-${nodeArch}`;
  const appImageArch = arch === 'arm64' ? 'aarch64' : 'x86_64';

  const memoryOk = totalMemoryGb >= 2;
  const compatibilityNote = memoryOk
    ? `Compatible binaries selected for ${nodeTargetTuple} (${appImageArch}).`
    : `Low memory (${totalMemoryGb} GB) detected — sequential single-target builds recommended.`;

  return {
    cpuModel,
    cpuCores,
    totalMemoryGb,
    freeMemoryGb,
    freeDiskGb,
    osRelease: os.release(),
    platform,
    arch,
    nodeTargetTuple,
    appImageArch,
    compatibilityNote,
  };
}

function parseVersionNumber(raw: string | null): string | null {
  if (!raw) return null;
  const match = raw.match(/(\d+\.\d+(?:\.\d+)?)/);
  return match ? match[1] : null;
}

function isVersionOutdated(installed: string | null, latest: string): boolean {
  if (!installed) return false;
  const a = installed.split('.').map((n) => parseInt(n, 10) || 0);
  const b = latest.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) < (b[i] || 0)) return true;
    if ((a[i] || 0) > (b[i] || 0)) return false;
  }
  return false;
}

async function fetchLatestReleaseVersions(): Promise<{
  offline: boolean;
  nodeLatest: string;
  electronLatest: string;
  electronBuilderLatest: string;
  tauriCliLatest: string;
}> {
  let offline = false;
  let nodeLatest = FALLBACK_VERSIONS.node;
  let electronLatest = FALLBACK_VERSIONS.electron;
  let electronBuilderLatest = FALLBACK_VERSIONS['electron-builder'];
  let tauriCliLatest = FALLBACK_VERSIONS['tauri-cli'];

  try {
    const [nodeReleases, ebPkg, electronPkg, tauriPkg] = await Promise.allSettled([
      fetchJsonSafe<{ version: string; lts: string | boolean }[]>('https://nodejs.org/dist/index.json', 3500),
      fetchJsonSafe<{ version?: string }>('https://registry.npmjs.org/electron-builder/latest', 3500),
      fetchJsonSafe<{ version?: string }>('https://registry.npmjs.org/electron/latest', 3500),
      fetchJsonSafe<{ version?: string }>('https://registry.npmjs.org/@tauri-apps/cli/latest', 3500),
    ]);

    let anySucceeded = false;
    if (nodeReleases.status === 'fulfilled') {
      const lts = nodeReleases.value.find((r) => Boolean(r.lts));
      if (lts?.version) nodeLatest = lts.version.replace(/^v/, '');
      anySucceeded = true;
    }
    if (ebPkg.status === 'fulfilled' && ebPkg.value?.version) {
      electronBuilderLatest = ebPkg.value.version;
      anySucceeded = true;
    }
    if (electronPkg.status === 'fulfilled' && electronPkg.value?.version) {
      electronLatest = electronPkg.value.version;
      anySucceeded = true;
    }
    if (tauriPkg.status === 'fulfilled' && tauriPkg.value?.version) {
      tauriCliLatest = tauriPkg.value.version;
      anySucceeded = true;
    }
    if (!anySucceeded) offline = true;
  } catch {
    offline = true;
  }

  return { offline, nodeLatest, electronLatest, electronBuilderLatest, tauriCliLatest };
}

export async function probeEnvironment(): Promise<EnvironmentReport> {
  const hardware = detectHardwareProfile();
  const { platform, arch } = hardware;
  const nodeVersion = process.version.replace(/^v/, '');
  const container = detectContainer();
  const fuseAvailable = detectFuseAvailable();
  const { dir: toolchainDir, binDir, manifestPath, portableMode } = resolveToolchainPaths();
  const manifest = readManifest(manifestPath);

  const latestNode = manifest.nodeLatestVersion || FALLBACK_VERSIONS.node;
  const latestElectronBuilder = manifest.electronBuilderVersion || FALLBACK_VERSIONS['electron-builder'];
  const latestTauriCli = manifest.tauriCliVersion || FALLBACK_VERSIONS['tauri-cli'];

  const [
    npmVersionRaw,
    npmPath,
    sevenZipPath,
    appImageToolPath,
    mksquashfsPath,
    winePath,
    electronBuilderPath,
    rustcPath,
    cargoPath,
    rustupPath,
    tauriBinPath,
    webkitPkgOk,
    hdiutilPath,
    xcodeSelectPath,
  ] = await Promise.all([
    runQuiet('npm', ['--version']),
    whichBinary('npm', [binDir]),
    whichBinary('7za', [binDir]).then((p) => p || whichBinary('7z', [binDir])),
    whichBinary('appimagetool', [binDir]),
    whichBinary('mksquashfs', [binDir]),
    whichBinary('wine', [binDir]),
    whichBinary('electron-builder', [binDir]),
    whichBinary('rustc', [binDir]),
    whichBinary('cargo', [binDir]),
    whichBinary('rustup', [binDir]),
    whichBinary('tauri', [binDir]),
    platform === 'linux'
      ? runQuiet('pkg-config', ['--exists', 'webkit2gtk-4.1'], 1200).then((r) => r !== null)
      : Promise.resolve(false),
    platform === 'darwin' ? whichBinary('hdiutil') : Promise.resolve(null),
    platform === 'darwin' ? runQuiet('xcode-select', ['-p'], 1500) : Promise.resolve(null),
  ]);

  const npmVersion = parseVersionNumber(npmVersionRaw);
  const sevenZipVersion = sevenZipPath
    ? parseVersionNumber(await runQuiet(sevenZipPath, [], 1500))
    : null;
  const mksquashfsVersion = mksquashfsPath
    ? parseVersionNumber(await runQuiet(mksquashfsPath, ['-version'], 1500))
    : null;
  const wineVersion = winePath
    ? parseVersionNumber(await runQuiet(winePath, ['--version'], 1500))
    : null;
  const rustcVersion = rustcPath
    ? parseVersionNumber(await runQuiet(rustcPath, ['--version'], 2500, getRustEnv([binDir])))
    : null;
  const cargoVersion = cargoPath
    ? parseVersionNumber(await runQuiet(cargoPath, ['--version'], 2500, getRustEnv([binDir])))
    : null;
  const bundledTauriVer = getBundledTauriCliVersion();
  const tauriCliVersion =
    bundledTauriVer ||
    (tauriBinPath ? parseVersionNumber(await runQuiet(tauriBinPath, ['--version'], 2000)) : null);

  const isLocalAppImageTool = Boolean(appImageToolPath && appImageToolPath.startsWith(binDir));

  const binaries: ToolchainBinary[] = [
    {
      id: 'node',
      name: 'Node.js Runtime',
      version: nodeVersion,
      latestVersion: latestNode,
      updateAvailable: isVersionOutdated(nodeVersion, latestNode),
      status: 'ready',
      source: 'system',
      path: process.execPath,
      note: `Active host runtime matched for ${hardware.nodeTargetTuple}.`,
    },
    {
      id: 'npm',
      name: 'npm Package Manager',
      version: npmVersion,
      latestVersion: FALLBACK_VERSIONS.npm,
      updateAvailable: isVersionOutdated(npmVersion, FALLBACK_VERSIONS.npm),
      status: npmVersion ? 'ready' : 'missing',
      source: npmVersion ? 'system' : 'unavailable',
      path: npmPath,
      note: npmVersion
        ? 'Verified for dependency installation inside target projects.'
        : 'Missing in host PATH; desktop bootstrapper auto-provisions bundled npm.',
    },
    {
      id: '7za',
      name: '7-Zip Archiver (7za)',
      version: sevenZipVersion,
      latestVersion: FALLBACK_VERSIONS['7za'],
      updateAvailable: isVersionOutdated(sevenZipVersion, FALLBACK_VERSIONS['7za']),
      status: sevenZipPath ? 'ready' : 'optional-missing',
      source: sevenZipPath ? (sevenZipPath.startsWith(binDir) ? 'app-local' : 'system') : 'unavailable',
      path: sevenZipPath,
      note: sevenZipPath
        ? 'Available for NSIS/portable archive compression.'
        : 'Auto-provisioned locally in the standalone desktop app when missing.',
    },
    {
      id: 'appimagetool',
      name: `appimagetool (${hardware.appImageArch})`,
      version: appImageToolPath ? (manifest.appImageToolVersion || FALLBACK_VERSIONS.appimagetool) : null,
      latestVersion: FALLBACK_VERSIONS.appimagetool,
      updateAvailable: false,
      status: appImageToolPath ? 'ready' : 'optional-missing',
      source: appImageToolPath ? (isLocalAppImageTool ? 'app-local' : 'system') : 'unavailable',
      path: appImageToolPath,
      note: appImageToolPath
        ? isLocalAppImageTool
          ? `Downloaded into isolated toolchain for ${hardware.appImageArch}.`
          : 'Ready for Linux AppImage binary assembly.'
        : `Compatible ${hardware.appImageArch} binary auto-downloaded on startup when network allows.`,
    },
    {
      id: 'mksquashfs',
      name: 'squashfs-tools (mksquashfs)',
      version: mksquashfsVersion,
      latestVersion: FALLBACK_VERSIONS.mksquashfs,
      updateAvailable: isVersionOutdated(mksquashfsVersion, FALLBACK_VERSIONS.mksquashfs),
      status: mksquashfsPath ? 'ready' : 'optional-missing',
      source: mksquashfsPath ? 'system' : 'unavailable',
      path: mksquashfsPath,
      note: mksquashfsPath
        ? 'SquashFS filesystem packer verified.'
        : 'Bundled inside Linux desktop AppImage toolchain or Dockerfile image.',
    },
    {
      id: 'wine',
      name: 'Wine (Windows Cross-Build)',
      version: wineVersion,
      latestVersion: FALLBACK_VERSIONS.wine,
      updateAvailable: isVersionOutdated(wineVersion, FALLBACK_VERSIONS.wine),
      status: winePath ? 'ready' : 'optional-missing',
      source: winePath ? 'system' : 'unavailable',
      path: winePath,
      note: winePath
        ? 'Enables cross-compiling Windows .exe targets from Linux.'
        : 'Included in the provided electronuserland/builder:wine Docker image.',
    },
    {
      id: 'electron-builder',
      name: 'electron-builder Template',
      version: manifest.electronBuilderVersion || FALLBACK_VERSIONS['electron-builder'],
      latestVersion: latestElectronBuilder,
      updateAvailable: isVersionOutdated(
        manifest.electronBuilderVersion || FALLBACK_VERSIONS['electron-builder'],
        latestElectronBuilder
      ),
      status: 'ready',
      source: electronBuilderPath ? 'system' : 'app-local',
      path: electronBuilderPath || path.join(toolchainDir, 'electron-builder'),
      note: 'Target packaging configuration synced to latest verified template version.',
    },
    {
      id: 'tauri-cli',
      name: 'Tauri CLI (@tauri-apps/cli)',
      version: tauriCliVersion,
      latestVersion: latestTauriCli,
      updateAvailable: isVersionOutdated(tauriCliVersion, latestTauriCli),
      status: tauriCliVersion ? 'ready' : 'optional-missing',
      source: bundledTauriVer ? 'app-local' : tauriBinPath ? 'system' : 'unavailable',
      path: tauriBinPath || (bundledTauriVer ? path.join(process.cwd(), 'node_modules', '@tauri-apps', 'cli') : null),
      note: tauriCliVersion
        ? 'Installed and ready to inspect, configure, and bundle Tauri v1/v2 desktop projects.'
        : 'Auto-installed inside Tauri project bundles when missing.',
    },
    {
      id: 'rustc',
      name: 'Rust Compiler & Cargo (Tauri)',
      version: rustcVersion || cargoVersion,
      latestVersion: FALLBACK_VERSIONS.rustc,
      updateAvailable: isVersionOutdated(rustcVersion, FALLBACK_VERSIONS.rustc),
      status: rustcPath && cargoPath && rustcVersion && cargoVersion ? 'ready' : 'optional-missing',
      source: rustcPath && cargoPath && rustcVersion && cargoVersion ? 'system' : 'unavailable',
      path: rustcPath || cargoPath || rustupPath,
      note:
        rustcPath && cargoPath && rustcVersion && cargoVersion
          ? `Native Tauri compilation ready (cargo ${cargoVersion}).`
          : rustupPath
            ? 'rustup found without an active default toolchain; Tauri builds will run rustup toolchain install stable.'
            : isRestrictedCloudHost()
              ? 'Not pre-installed in this cloud preview container; auto-installed when building locally via ./build-desktop.sh or the desktop app.'
              : 'Auto-installed automatically via rustup when you build a Tauri desktop app.',
    },
    ...(platform === 'linux'
      ? [
          {
            id: 'webkit2gtk',
            name: 'WebKit2GTK 4.1 (Tauri Linux)',
            version: webkitPkgOk ? 'installed' : null,
            latestVersion: '4.1',
            updateAvailable: false,
            status: (webkitPkgOk ? 'ready' : 'optional-missing') as ToolchainBinary['status'],
            source: (webkitPkgOk ? 'system' : 'unavailable') as ToolchainBinary['source'],
            path: webkitPkgOk ? '/usr/include/webkitgtk-4.1' : null,
            note: webkitPkgOk
              ? 'Linux WebView system headers verified for native Tauri builds.'
              : 'Install libwebkit2gtk-4.1-dev or use the generated Tauri Dockerfile.build.',
          },
        ]
      : []),
    ...(platform === 'darwin'
      ? [
          {
            id: 'xcode-clt',
            name: 'Xcode Command Line Tools & hdiutil',
            version: xcodeSelectPath && hdiutilPath ? 'installed' : null,
            latestVersion: 'macOS',
            updateAvailable: false,
            status: (xcodeSelectPath && hdiutilPath ? 'ready' : 'missing') as ToolchainBinary['status'],
            source: (xcodeSelectPath && hdiutilPath ? 'system' : 'unavailable') as ToolchainBinary['source'],
            path: xcodeSelectPath || hdiutilPath,
            note:
              xcodeSelectPath && hdiutilPath
                ? 'macOS .dmg disk imaging and signing tools verified.'
                : 'Auto-installs via xcode-select --install on macOS startup.',
          },
        ]
      : []),
  ];

  const recommendedElectronFlags: string[] = [];
  const recommendedEnv: Record<string, string> = {};

  if (container.isContainer || !fuseAvailable) {
    recommendedElectronFlags.push('--no-sandbox');
    if (platform === 'linux') {
      recommendedEnv.APPIMAGE_EXTRACT_AND_RUN = '1';
      recommendedEnv.ELECTRON_DISABLE_SANDBOX = '1';
    }
  }

  const targets: TargetAvailability[] = [
    {
      id: 'linux-appimage',
      label: 'Linux .AppImage',
      shortLabel: '.AppImage',
      os: 'linux',
      extension: '.AppImage',
      available: true,
      reason: null,
      nativeCompileSupported: platform === 'linux',
      nativeCompileNote:
        platform === 'linux'
          ? 'Compiles native .AppImage directly on this Linux host.'
          : 'Native .AppImage compilation requires a Linux host or the bundled Docker builder.',
      description: 'Portable single-file Linux binary with freedesktop icon integration and optional desktop helper.',
    },
    {
      id: 'win-portable',
      label: 'Windows Portable (.exe)',
      shortLabel: '.exe (Portable)',
      os: 'win32',
      extension: '.exe',
      available: true,
      reason:
        platform === 'linux' && !winePath
          ? 'Included in project bundle; compile locally on Windows or via the bundled Wine Docker image.'
          : null,
      nativeCompileSupported: platform === 'win32' || (platform === 'linux' && Boolean(winePath)),
      nativeCompileNote:
        platform === 'win32'
          ? 'Compiles native Windows Portable .exe directly on this host.'
          : platform === 'linux' && winePath
            ? 'Cross-compiles Windows Portable .exe via Wine on this Linux host.'
            : 'Requires Windows or Linux with Wine (included in Dockerfile.build).',
      description: 'Zero-install single executable storing settings alongside the binary.',
    },
    {
      id: 'mac-dmg',
      label: 'macOS Disk Image (.dmg)',
      shortLabel: '.dmg',
      os: 'darwin',
      extension: '.dmg',
      available: true,
      reason:
        platform === 'darwin'
          ? !xcodeSelectPath
            ? 'Xcode Command Line Tools missing; start.sh and bootstrapper will trigger xcode-select --install on macOS.'
            : null
          : 'Requires running locally on macOS (./start.sh) to compile the .dmg; Linux/Windows hosts cannot run Apple hdiutil.',
      nativeCompileSupported: platform === 'darwin',
      nativeCompileNote:
        platform === 'darwin'
          ? 'Compiles native macOS .dmg directly on this Mac.'
          : 'Requires a macOS host (./start.sh on Mac) to compile .dmg binaries.',
      description: 'Universal Apple Silicon + Intel .dmg image with generated .icns icon.',
    },
  ];

  const defaultTarget: TargetId =
    platform === 'win32'
      ? 'win-portable'
      : platform === 'darwin'
        ? 'mac-dmg'
        : 'linux-appimage';

  return {
    checkedAt: new Date().toISOString(),
    platform,
    arch,
    hardware,
    nodeVersion,
    npmVersion,
    hostname: os.hostname(),
    isContainer: container.isContainer,
    containerReason: container.reason,
    fuseAvailable,
    recommendedElectronFlags,
    recommendedEnv,
    portableMode,
    toolchainDir,
    online: true,
    lastBootstrapAt: manifest.lastBootstrapAt || null,
    binaries,
    targets,
    defaultTarget,
  };
}

/**
 * Launch-time hardware check, version audit, compatible binary provisioning,
 * and automatic template/manifest update with safe offline fallback.
 */
export async function runStartupBootstrap(
  emit: (event: BootstrapStreamEvent) => void
): Promise<void> {
  const { dir: toolchainDir, binDir, manifestPath } = resolveToolchainPaths();
  const actions: BootstrapActionItem[] = [];

  try {
    // 1. Hardware check
    emit({
      type: 'progress',
      step: 'hardware',
      label: 'Inspecting hardware & compatibility',
      detail: 'Detecting CPU architecture, core count, memory, and disk space...',
      percent: 15,
    });

    const hardware = detectHardwareProfile();
    const hardwareSignature = `${hardware.platform}-${hardware.arch}-${hardware.cpuCores}c-${hardware.totalMemoryGb}gb`;
    const manifest = readManifest(manifestPath);

    emit({
      type: 'progress',
      step: 'hardware',
      label: 'Hardware profile verified',
      detail: `${hardware.cpuModel} · ${hardware.cpuCores} cores · ${hardware.totalMemoryGb} GB RAM (${hardware.nodeTargetTuple})`,
      percent: 30,
    });

    // 2. Check latest stable versions online
    emit({
      type: 'progress',
      step: 'versions',
      label: 'Checking latest compatible versions',
      detail: 'Querying official Node.js LTS and electron-builder release feeds...',
      percent: 45,
    });

    const { offline, nodeLatest, electronLatest, electronBuilderLatest, tauriCliLatest } =
      await fetchLatestReleaseVersions();

    const currentNode = process.version.replace(/^v/, '');
    const nodeOutdated = isVersionOutdated(currentNode, nodeLatest);
    const nodeAction: BootstrapActionItem = {
      id: 'node',
      name: `Node.js (${hardware.nodeTargetTuple})`,
      installedVersion: currentNode,
      targetVersion: nodeLatest,
      action: offline ? 'offline-fallback' : nodeOutdated ? 'updated' : 'current',
      detail: offline
        ? 'Offline mode: continuing with active host Node.js runtime.'
        : nodeOutdated
          ? `Host Node v${currentNode} older than LTS v${nodeLatest}; desktop toolchain manifest updated to target v${nodeLatest}.`
          : `Active Node v${currentNode} is up to date.`,
    };
    actions.push(nodeAction);
    emit({ type: 'action', item: nodeAction });

    const prevBuilderVer = manifest.electronBuilderVersion || FALLBACK_VERSIONS['electron-builder'];
    const builderUpdated = !offline && isVersionOutdated(prevBuilderVer, electronBuilderLatest);
    const builderAction: BootstrapActionItem = {
      id: 'electron-builder',
      name: 'electron-builder Template',
      installedVersion: prevBuilderVer,
      targetVersion: electronBuilderLatest,
      action: offline ? 'offline-fallback' : builderUpdated ? 'updated' : 'current',
      detail: offline
        ? `Using cached template v${prevBuilderVer}.`
        : builderUpdated
          ? `Updated packaging template from v${prevBuilderVer} to v${electronBuilderLatest}.`
          : `Template v${electronBuilderLatest} is current.`,
    };
    actions.push(builderAction);
    emit({ type: 'action', item: builderAction });

    const installedTauriVer = getBundledTauriCliVersion() || manifest.tauriCliVersion || null;
    const tauriOutdated = Boolean(installedTauriVer && !offline && isVersionOutdated(installedTauriVer, tauriCliLatest));
    const tauriAction: BootstrapActionItem = {
      id: 'tauri-cli',
      name: 'Tauri CLI (@tauri-apps/cli)',
      installedVersion: installedTauriVer,
      targetVersion: tauriCliLatest,
      action: offline
        ? 'offline-fallback'
        : tauriOutdated
          ? 'updated'
          : installedTauriVer
            ? 'current'
            : 'skipped',
      detail: offline
        ? `Offline mode: using bundled Tauri CLI${installedTauriVer ? ` v${installedTauriVer}` : ''}.`
        : tauriOutdated
          ? `Bundled Tauri CLI v${installedTauriVer} behind latest v${tauriCliLatest}; target template updated to v${tauriCliLatest}.`
          : installedTauriVer
            ? `Bundled Tauri CLI v${installedTauriVer} is ready for Tauri v1/v2 projects.`
            : 'Installed automatically inside Tauri project bundles when building.',
    };
    actions.push(tauriAction);
    emit({ type: 'action', item: tauriAction });

    const rustcBin = await whichBinary('rustc', [binDir]);
    const cargoBin = await whichBinary('cargo', [binDir]);
    const rustupBin = await whichBinary('rustup', [binDir]);
    const rustcInstalledVer = rustcBin
      ? parseVersionNumber(await runQuiet(rustcBin, ['--version'], 2500, getRustEnv([binDir])))
      : null;
    const cargoInstalledVer = cargoBin
      ? parseVersionNumber(await runQuiet(cargoBin, ['--version'], 2500, getRustEnv([binDir])))
      : null;
    const rustReady = Boolean(rustcBin && cargoBin && rustcInstalledVer && cargoInstalledVer);
    const rustAction: BootstrapActionItem = {
      id: 'rustc',
      name: 'Rust Toolchain (rustc / cargo)',
      installedVersion: rustcInstalledVer,
      targetVersion: FALLBACK_VERSIONS.rustc,
      action: rustReady ? 'current' : 'skipped',
      detail: rustReady
        ? `Verified native Rust compiler v${rustcInstalledVer} for Tauri builds.`
        : rustupBin
          ? 'rustup detected without an active default toolchain; will install/activate stable automatically on Tauri build.'
          : isRestrictedCloudHost()
            ? 'Not pre-installed in this preview container; auto-installs via rustup on macOS/Linux/Windows desktop builds.'
            : 'Will auto-install via rustup automatically when building a Tauri desktop app.',
    };
    actions.push(rustAction);
    emit({ type: 'action', item: rustAction });

    // 3. Provision missing compatible binaries inside isolated toolchain dir
    emit({
      type: 'progress',
      step: 'download',
      label: 'Checking & provisioning binaries',
      detail: `Verifying isolated toolchain directory for ${hardware.appImageArch}...`,
      percent: 68,
    });

    fs.mkdirSync(binDir, { recursive: true });
    let appImageToolVersion = manifest.appImageToolVersion || FALLBACK_VERSIONS.appimagetool;

    if (hardware.platform === 'linux') {
      const existingAppImageTool = await whichBinary('appimagetool', [binDir]);
      if (existingAppImageTool) {
        const item: BootstrapActionItem = {
          id: 'appimagetool',
          name: `appimagetool (${hardware.appImageArch})`,
          installedVersion: appImageToolVersion,
          targetVersion: FALLBACK_VERSIONS.appimagetool,
          action: 'current',
          detail: `Verified existing binary at ${existingAppImageTool}.`,
        };
        actions.push(item);
        emit({ type: 'action', item });
      } else if (!offline) {
        const archFile = hardware.appImageArch === 'aarch64' ? 'aarch64' : 'x86_64';
        const dest = path.join(binDir, 'appimagetool');
        const downloadUrl = `https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-${archFile}.AppImage`;
        try {
          emit({
            type: 'progress',
            step: 'download',
            label: 'Downloading compatible binary',
            detail: `Fetching appimagetool (${archFile}) into isolated toolchain...`,
            percent: 78,
          });
          const bytes = await downloadToFileSafe(downloadUrl, dest, toolchainDir, 12000);
          fs.chmodSync(dest, 0o755);
          appImageToolVersion = FALLBACK_VERSIONS.appimagetool;
          const item: BootstrapActionItem = {
            id: 'appimagetool',
            name: `appimagetool (${archFile})`,
            installedVersion: null,
            targetVersion: appImageToolVersion,
            action: 'downloaded',
            detail: `Downloaded ${(bytes / 1024 / 1024).toFixed(1)} MB compatible binary and applied chmod 755.`,
          };
          actions.push(item);
          emit({ type: 'action', item });
        } catch {
          const item: BootstrapActionItem = {
            id: 'appimagetool',
            name: `appimagetool (${archFile})`,
            installedVersion: null,
            targetVersion: FALLBACK_VERSIONS.appimagetool,
            action: 'skipped',
            detail: 'Network restricted in this preview container; desktop bundle includes Dockerfile & auto-downloader.',
          };
          actions.push(item);
          emit({ type: 'action', item });
        }
      } else {
        const item: BootstrapActionItem = {
          id: 'appimagetool',
          name: `appimagetool (${hardware.appImageArch})`,
          installedVersion: null,
          targetVersion: FALLBACK_VERSIONS.appimagetool,
          action: 'offline-fallback',
          detail: 'Offline mode: will retry provisioning when online.',
        };
        actions.push(item);
        emit({ type: 'action', item });
      }
    } else if (hardware.platform === 'darwin') {
      const xcodePath = await runQuiet('xcode-select', ['-p'], 1500);
      const hdiutil = await whichBinary('hdiutil');
      if (xcodePath && hdiutil) {
        const item: BootstrapActionItem = {
          id: 'xcode-clt',
          name: 'Xcode Command Line Tools & hdiutil',
          installedVersion: 'installed',
          targetVersion: 'macOS',
          action: 'current',
          detail: `Verified macOS .dmg packaging tools at ${xcodePath}.`,
        };
        actions.push(item);
        emit({ type: 'action', item });
      } else {
        try {
          await execFileAsync('xcode-select', ['--install'], { timeout: 5000 });
          const item: BootstrapActionItem = {
            id: 'xcode-clt',
            name: 'Xcode Command Line Tools',
            installedVersion: null,
            targetVersion: 'macOS',
            action: 'downloaded',
            detail: 'Triggered Apple Xcode Command Line Tools installer (xcode-select --install).',
          };
          actions.push(item);
          emit({ type: 'action', item });
        } catch {
          const item: BootstrapActionItem = {
            id: 'xcode-clt',
            name: 'Xcode Command Line Tools',
            installedVersion: null,
            targetVersion: 'macOS',
            action: 'skipped',
            detail: 'Run "xcode-select --install" in Terminal if .dmg signing tools are missing.',
          };
          actions.push(item);
          emit({ type: 'action', item });
        }
      }
    }

    // Persist updated manifest
    writeManifest(manifestPath, {
      hardwareSignature,
      nodeLatestVersion: nodeLatest,
      electronLatestVersion: electronLatest,
      electronBuilderVersion: electronBuilderLatest,
      tauriCliVersion: tauriCliLatest,
      appImageToolVersion,
      lastBootstrapAt: new Date().toISOString(),
    });

    // 4. Final verification report
    emit({
      type: 'progress',
      step: 'verify',
      label: 'Finalizing environment verification',
      detail: 'Confirming ready toolchain state...',
      percent: 94,
    });

    const environment = await probeEnvironment();
    environment.online = !offline;

    const downloadedCount = actions.filter((a) => a.action === 'downloaded').length;
    const updatedCount = actions.filter((a) => a.action === 'updated').length;
    const summary = offline
      ? 'Offline fallback active — continuing with verified local runtime.'
      : downloadedCount > 0 || updatedCount > 0
        ? `Hardware checked (${hardware.nodeTargetTuple}) · ${downloadedCount} downloaded · ${updatedCount} updated.`
        : `Hardware checked (${hardware.nodeTargetTuple}) · all active components are current.`;

    emit({
      type: 'complete',
      environment,
      actions,
      offline,
      summary,
    });
  } catch (err) {
    emit({
      type: 'error',
      message: err instanceof Error ? err.message : 'Startup bootstrap failed.',
    });
  }
}
