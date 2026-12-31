import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync, spawn } from 'child_process';
import { createRequire } from 'module';
import JSZip from 'jszip';
import {
  ensureRustToolchain,
  getRustEnv,
  isRestrictedCloudHost,
  resolveToolchainPaths,
} from './environment.ts';
import { buildElectronBuilderFlags } from './targetTemplates.ts';
import type {
  BuildConfig,
  CompiledArtifact,
  EnvironmentReport,
  SkippedCompileTarget,
  TargetId,
} from '../src/shared/types.ts';

export interface StoredArtifactFile {
  id: string;
  targetId: TargetId;
  fileName: string;
  extension: string;
  contentType: string;
  sizeBytes: number;
  filePath: string;
}

export interface StoredBuildArtifacts {
  buildId: string;
  createdAt: number;
  bundleFileName: string;
  bundleSizeBytes: number;
  bundlePath: string;
  artifacts: Map<string, StoredArtifactFile>;
}

const ARTIFACT_ROOT = path.join(os.tmpdir(), 'googleaistudio-appmaker-artifacts');
const ARTIFACT_TTL_MS = 30 * 60 * 1000;
const MAX_CACHED_ARTIFACT_BUILDS = 6;
const artifactBuilds = new Map<string, StoredBuildArtifacts>();

function safeRmDirSync(dirPath: string): void {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
  } catch {
    // Ignore transient locks when pruning old build artifacts
  }
}

function copyFileWithRetrySync(srcPath: string, destPath: string, attempts = 8, delayMs = 250): void {
  const retryCodes = new Set(['EBUSY', 'EPERM', 'EACCES']);
  for (let i = 0; i < attempts; i++) {
    try {
      fs.copyFileSync(srcPath, destPath);
      return;
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code && retryCodes.has(code) && i < attempts - 1) {
        const until = Date.now() + delayMs;
        while (Date.now() < until) {
          // Brief synchronous backoff while antivirus releases handle on newly emitted .exe
        }
        continue;
      }
      throw err;
    }
  }
}

export function pruneArtifactStore(): void {
  const now = Date.now();
  for (const [id, entry] of artifactBuilds.entries()) {
    if (now - entry.createdAt > ARTIFACT_TTL_MS) {
      artifactBuilds.delete(id);
      safeRmDirSync(path.join(ARTIFACT_ROOT, id));
    }
  }
  while (artifactBuilds.size > MAX_CACHED_ARTIFACT_BUILDS) {
    const oldestKey = artifactBuilds.keys().next().value;
    if (!oldestKey) break;
    artifactBuilds.delete(oldestKey);
    safeRmDirSync(path.join(ARTIFACT_ROOT, oldestKey));
  }
}

export function registerBuildOutput(
  buildId: string,
  bundleBuffer: Buffer,
  bundleFileName: string,
  compiledFiles: StoredArtifactFile[]
): StoredBuildArtifacts {
  pruneArtifactStore();
  const buildDir = path.join(ARTIFACT_ROOT, buildId);
  fs.mkdirSync(buildDir, { recursive: true });

  const bundlePath = path.join(buildDir, bundleFileName);
  fs.writeFileSync(bundlePath, bundleBuffer);

  const map = new Map<string, StoredArtifactFile>();
  for (const item of compiledFiles) {
    map.set(item.id, item);
  }

  const record: StoredBuildArtifacts = {
    buildId,
    createdAt: Date.now(),
    bundleFileName,
    bundleSizeBytes: bundleBuffer.length,
    bundlePath,
    artifacts: map,
  };
  artifactBuilds.set(buildId, record);
  return record;
}

export function getStoredBuild(buildId: string): StoredBuildArtifacts | null {
  if (!/^[a-f0-9]{24}$/.test(buildId)) return null;
  return artifactBuilds.get(buildId) || null;
}

export function getStoredArtifact(buildId: string, artifactId: string): StoredArtifactFile | null {
  if (!/^[a-f0-9]{16}$/.test(artifactId)) return null;
  const build = getStoredBuild(buildId);
  if (!build) return null;
  return build.artifacts.get(artifactId) || null;
}

function getContentTypeForExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.dmg':
      return 'application/x-apple-diskimage';
    case '.exe':
      return 'application/vnd.microsoft.portable-executable';
    case '.appimage':
      return 'application/x-executable';
    default:
      return 'application/octet-stream';
  }
}

function inferTargetId(fileName: string, compilableTargets: TargetId[]): TargetId {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.dmg')) return 'mac-dmg';
  if (lower.endsWith('.appimage')) return 'linux-appimage';
  if (lower.endsWith('.exe')) {
    return 'win-portable';
  }
  return compilableTargets[0] || 'linux-appimage';
}

function runStreamingCommand(
  cmd: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  onLine: (level: 'info' | 'command' | 'warn' | 'error', line: string) => void,
  timeoutMs = 8 * 60 * 1000
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env, shell: false });
    let settled = false;
    let stdoutBuf = '';
    let stderrBuf = '';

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
        if (clean) onLine(level, clean);
      }
      return rem;
    };

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuf = flush(stdoutBuf + chunk.toString('utf8'), 'info');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBuf = flush(stderrBuf + chunk.toString('utf8'), 'warn');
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
      flush(stdoutBuf, 'info', true);
      flush(stderrBuf, 'warn', true);
      if (!settled) {
        settled = true;
        resolve(code ?? 1);
      }
    });
  });
}

function resolveNpmCommand(args: string[]): { cmd: string; args: string[] } {
  if (process.platform === 'win32') {
    const nodeDir = path.dirname(process.execPath);
    const candidates = [
      path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      path.join(nodeDir, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    ];
    const npmCli = candidates.find((c) => fs.existsSync(c));
    if (npmCli) {
      return { cmd: process.execPath, args: [npmCli, ...args] };
    }
  }
  return { cmd: 'npm', args };
}

function resolveNodeBinary(pathEnv: string): string | null {
  const exeName = process.platform === 'win32' ? 'node.exe' : 'node';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, exeName);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // Skip unreadable PATH entry
    }
  }
  return null;
}

async function writeZipWorkspaceToDisk(zip: JSZip, workDir: string): Promise<void> {
  const resolvedRoot = path.resolve(workDir);
  for (const [relPath, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const normalized = relPath.replace(/\\/g, '/');
    if (normalized.startsWith('/') || normalized.includes('..')) continue;
    const destPath = path.resolve(resolvedRoot, normalized);
    if (!destPath.startsWith(resolvedRoot + path.sep)) continue;
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const data = await entry.async('nodebuffer');
    fs.writeFileSync(destPath, data);
    if (normalized.endsWith('.sh')) {
      fs.chmodSync(destPath, 0o755);
    }
  }
}

function findCompiledBinaries(releaseDir: string): string[] {
  if (!fs.existsSync(releaseDir)) return [];
  const results: string[] = [];

  const scan = (dir: string, depth: number) => {
    if (depth > 2) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (/unpacked|\.app$/i.test(entry.name)) continue;
        scan(full, depth + 1);
      } else if (entry.isFile()) {
        if (/\.(dmg|exe|AppImage)$/i.test(entry.name) && !entry.name.endsWith('.blockmap')) {
          results.push(full);
        }
      }
    }
  };

  scan(releaseDir, 0);
  return results;
}

export interface NativeCompileResult {
  artifacts: CompiledArtifact[];
  storedFiles: StoredArtifactFile[];
  skippedTargets: SkippedCompileTarget[];
  compileError: string | null;
}

export async function compileNativeTargets(options: {
  buildId: string;
  config: BuildConfig;
  environment: EnvironmentReport;
  outZip: JSZip;
  workDir: string;
  hasWebBuildScript: boolean;
  serverEntryFile?: string | null;
  onLog: (level: 'info' | 'command' | 'success' | 'warn' | 'error', message: string) => void;
}): Promise<NativeCompileResult> {
  const {
    buildId,
    config,
    environment,
    outZip,
    workDir,
    hasWebBuildScript,
    serverEntryFile = null,
    onLog,
  } = options;

  const compilableTargets: TargetId[] = [];
  const skippedTargets: SkippedCompileTarget[] = [];

  for (const tid of config.targets) {
    const info = environment.targets.find((t) => t.id === tid);
    if (info?.nativeCompileSupported) {
      compilableTargets.push(tid);
    } else {
      skippedTargets.push({
        targetId: tid,
        label: info?.label || tid,
        reason:
          info?.nativeCompileNote ||
          `${info?.label || tid} cannot compile on ${environment.platform} (${environment.arch}).`,
      });
    }
  }

  for (const skipped of skippedTargets) {
    onLog('warn', `Skipped ${skipped.label}: ${skipped.reason}`);
  }

  if (compilableTargets.length === 0) {
    return {
      artifacts: [],
      storedFiles: [],
      skippedTargets,
      compileError: null,
    };
  }

  const { dir: toolchainDir, binDir } = resolveToolchainPaths();
  const extraMacDirs =
    process.platform === 'darwin'
      ? ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', '/usr/local/sbin']
      : [];
  const sanitizedParentEnv: NodeJS.ProcessEnv = { ...process.env };
  // Never leak the packaged Electron server's production/port/ASAR env into child npm/builder builds.
  // NODE_ENV=production causes `npm install` to omit devDependencies (including electron & electron-builder).
  delete sanitizedParentEnv.NODE_ENV;
  delete sanitizedParentEnv.APP_ROOT;
  delete sanitizedParentEnv.PORT;
  delete sanitizedParentEnv.HOST;
  delete sanitizedParentEnv.ELECTRON_RUN_AS_NODE;
  delete sanitizedParentEnv.npm_config_omit;
  delete sanitizedParentEnv.npm_config_only;
  delete sanitizedParentEnv.npm_config_production;
  delete sanitizedParentEnv.NPM_CONFIG_OMIT;
  delete sanitizedParentEnv.NPM_CONFIG_ONLY;
  delete sanitizedParentEnv.NPM_CONFIG_PRODUCTION;

  const buildPath = [binDir, ...extraMacDirs, ...(process.env.PATH || '').split(path.delimiter)]
    .filter(Boolean)
    .join(path.delimiter);
  const buildEnv: NodeJS.ProcessEnv = {
    ...sanitizedParentEnv,
    PATH: buildPath,
    ELECTRON_CACHE: path.join(toolchainDir, 'cache', 'electron'),
    ELECTRON_BUILDER_CACHE: path.join(toolchainDir, 'cache', 'electron-builder'),
    ...(environment.isContainer || !environment.fuseAvailable
      ? {
          APPIMAGE_EXTRACT_AND_RUN: '1',
          ELECTRON_DISABLE_SANDBOX: '1',
        }
      : {}),
  };

  try {
    onLog('info', `Writing workspace to disk for native compilation (${compilableTargets.join(', ')})...`);
    await writeZipWorkspaceToDisk(outZip, workDir);

    const installCmd = resolveNpmCommand([
      'install',
      '--include=dev',
      '--no-audit',
      '--no-fund',
      '--loglevel=error',
    ]);
    onLog('command', `$ npm install --include=dev`);
    let code = await runStreamingCommand(installCmd.cmd, installCmd.args, workDir, buildEnv, onLog);
    if (code !== 0) {
      onLog('warn', 'npm install failed; retrying with --legacy-peer-deps...');
      const retryCmd = resolveNpmCommand([
        'install',
        '--include=dev',
        '--legacy-peer-deps',
        '--no-audit',
        '--no-fund',
        '--loglevel=error',
      ]);
      code = await runStreamingCommand(retryCmd.cmd, retryCmd.args, workDir, buildEnv, onLog);
      if (code !== 0) {
        throw new Error(`npm install exited with code ${code}.`);
      }
    }

    if (hasWebBuildScript) {
      onLog('command', '$ npm run build');
      const webCmd = resolveNpmCommand(['run', 'build']);
      const buildCode = await runStreamingCommand(webCmd.cmd, webCmd.args, workDir, buildEnv, onLog);
      if (buildCode !== 0) {
        throw new Error(`Project web build (npm run build) failed with code ${buildCode}.`);
      }
    }

    if (serverEntryFile) {
      onLog(
        'command',
        `$ esbuild ${serverEntryFile} --bundle --platform=node --format=cjs --packages=external --outfile=dist-server.cjs`
      );
      const localEsbuildJs = path.join(workDir, 'node_modules', 'esbuild', 'lib', 'main.js');
      let esbuildMod: typeof import('esbuild') | null = null;
      if (fs.existsSync(localEsbuildJs)) {
        const workRequire = createRequire(path.join(workDir, 'package.json'));
        esbuildMod = workRequire(localEsbuildJs) as typeof import('esbuild');
      } else {
        try {
          esbuildMod = await import('esbuild');
        } catch {
          esbuildMod = null;
        }
      }

      if (esbuildMod) {
        await esbuildMod.build({
          entryPoints: [path.join(workDir, serverEntryFile)],
          bundle: true,
          platform: 'node',
          format: 'cjs',
          packages: 'external',
          outfile: path.join(workDir, 'dist-server.cjs'),
          logLevel: 'silent',
        });
        onLog(
          'success',
          `Bundled backend server (${serverEntryFile} -> dist-server.cjs) for embedded Electron startup.`
        );
      } else {
        const esCmd = resolveNpmCommand([
          'exec',
          '--yes',
          '--',
          'esbuild',
          serverEntryFile,
          '--bundle',
          '--platform=node',
          '--format=cjs',
          '--packages=external',
          '--outfile=dist-server.cjs',
        ]);
        const esCode = await runStreamingCommand(esCmd.cmd, esCmd.args, workDir, buildEnv, onLog);
        if (esCode !== 0) {
          throw new Error(`Failed to bundle backend server (${serverEntryFile}) with code ${esCode}.`);
        }
      }
    }

    const ebFlags = buildElectronBuilderFlags(compilableTargets);
    const ebCliJs = path.join(workDir, 'node_modules', 'electron-builder', 'cli.js');
    if (!fs.existsSync(ebCliJs)) {
      throw new Error('electron-builder CLI was not installed inside project workspace.');
    }

    onLog('command', `$ electron-builder ${ebFlags.join(' ')}`);
    const systemNode = process.versions.electron ? resolveNodeBinary(buildPath) : null;
    const ebCmd = systemNode || process.execPath;
    const ebEnv: NodeJS.ProcessEnv =
      process.versions.electron && !systemNode
        ? { ...buildEnv, ELECTRON_RUN_AS_NODE: '1' }
        : buildEnv;
    const ebCode = await runStreamingCommand(
      ebCmd,
      [ebCliJs, ...ebFlags],
      workDir,
      ebEnv,
      onLog
    );
    if (ebCode !== 0) {
      throw new Error(`electron-builder exited with code ${ebCode}.`);
    }

    const releaseDir = path.join(workDir, 'release');
    const binaryPaths = findCompiledBinaries(releaseDir);
    if (binaryPaths.length === 0) {
      throw new Error('electron-builder finished without producing a .dmg, .exe, or .AppImage binary.');
    }

    const buildOutDir = path.join(ARTIFACT_ROOT, buildId);
    fs.mkdirSync(buildOutDir, { recursive: true });

    const storedFiles: StoredArtifactFile[] = [];
    const artifacts: CompiledArtifact[] = [];

    for (const srcPath of binaryPaths) {
      const fileName = path.basename(srcPath);
      const ext = path.extname(fileName);
      const artifactId = crypto.randomBytes(8).toString('hex');
      const destPath = path.join(buildOutDir, fileName);
      copyFileWithRetrySync(srcPath, destPath);
      if (ext.toLowerCase() === '.appimage') {
        fs.chmodSync(destPath, 0o755);
      } else if (process.platform === 'darwin' && ext.toLowerCase() === '.dmg') {
        try {
          execFileSync('xattr', ['-cr', destPath], { stdio: 'ignore' });
        } catch {
          // Ignore if no extended attributes exist
        }
      } else if (process.platform === 'win32' && ext.toLowerCase() === '.exe') {
        try {
          fs.unlinkSync(`${destPath}:Zone.Identifier`);
        } catch {
          // Ignore if no Zone.Identifier stream exists
        }
      }
      const stat = fs.statSync(destPath);
      const targetId = inferTargetId(fileName, compilableTargets);

      storedFiles.push({
        id: artifactId,
        targetId,
        fileName,
        extension: ext,
        contentType: getContentTypeForExt(ext),
        sizeBytes: stat.size,
        filePath: destPath,
      });

      artifacts.push({
        id: artifactId,
        targetId,
        fileName,
        extension: ext,
        sizeBytes: stat.size,
        downloadUrl: `/api/builds/${buildId}/artifacts/${artifactId}`,
      });

      onLog('success', `Compiled native executable: ${fileName} (${Math.round(stat.size / 1024)} KB)`);
    }

    return {
      artifacts,
      storedFiles,
      skippedTargets,
      compileError: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Native desktop compilation failed.';
    onLog('error', `Native compilation stopped: ${message}`);
    return {
      artifacts: [],
      storedFiles: [],
      skippedTargets,
      compileError: message,
    };
  }
}

function findTauriCompiledBinaries(bundleDir: string): string[] {
  if (!fs.existsSync(bundleDir)) return [];
  const results: string[] = [];

  const scan = (dir: string, depth: number) => {
    if (depth > 3) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (/\.app$/i.test(entry.name)) continue;
        scan(full, depth + 1);
      } else if (entry.isFile()) {
        if (/\.(dmg|exe|msi|AppImage|deb)$/i.test(entry.name)) {
          results.push(full);
        }
      }
    }
  };

  scan(bundleDir, 0);
  return results;
}

function detectRustHostTriple(rustcPath: string | null, env: NodeJS.ProcessEnv): string {
  try {
    const out = execFileSync(rustcPath || 'rustc', ['-vV'], {
      env,
      encoding: 'utf8',
      timeout: 4000,
    });
    const m = out.match(/^host:\s*(\S+)/m);
    if (m?.[1]) return m[1].trim();
  } catch {
    // Fallback below
  }
  if (process.platform === 'darwin') {
    return process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
  }
  if (process.platform === 'win32') {
    return process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  }
  return process.arch === 'arm64' ? 'aarch64-unknown-linux-gnu' : 'x86_64-unknown-linux-gnu';
}

function readTauriBundleEntries(configPath: string): {
  externalBins: string[];
  literalResources: string[];
} {
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>;
    const v2Bundle =
      parsed.bundle && typeof parsed.bundle === 'object'
        ? (parsed.bundle as Record<string, unknown>)
        : null;
    const v1Tauri =
      parsed.tauri && typeof parsed.tauri === 'object'
        ? (parsed.tauri as Record<string, unknown>)
        : null;
    const v1Bundle =
      v1Tauri?.bundle && typeof v1Tauri.bundle === 'object'
        ? (v1Tauri.bundle as Record<string, unknown>)
        : null;
    const bundle = v2Bundle || v1Bundle || {};

    const rawExternal = bundle.externalBin;
    const externalBins = Array.isArray(rawExternal)
      ? rawExternal.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : typeof rawExternal === 'string' && rawExternal.trim()
        ? [rawExternal.trim()]
        : [];

    const rawResources = bundle.resources;
    const resourceStrings: string[] = Array.isArray(rawResources)
      ? rawResources.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : rawResources && typeof rawResources === 'object'
        ? Object.keys(rawResources as Record<string, unknown>)
        : [];
    const literalResources = resourceStrings.filter(
      (r) => !/[*?[\]{}]/.test(r) && !r.startsWith('http')
    );

    return { externalBins, literalResources };
  } catch {
    return { externalBins: [], literalResources: [] };
  }
}

function findWindowsWinget(pathEnv: string): string | null {
  if (process.platform !== 'win32') return null;
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const candidates = [
    path.join(localAppData, 'Microsoft', 'WindowsApps', 'winget.exe'),
    ...pathEnv.split(path.delimiter).filter(Boolean).map((d) => path.join(d, 'winget.exe')),
  ];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch {
      // Continue
    }
  }
  try {
    const out = execFileSync('where.exe', ['winget.exe'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).trim();
    const first = out.split(/\r?\n/)[0]?.trim();
    if (first) return first;
  } catch {
    // winget not available
  }
  return null;
}

function findWindowsVsInstallation(): string | null {
  if (process.platform !== 'win32') return null;
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const vswherePath = path.join(
    programFilesX86,
    'Microsoft Visual Studio',
    'Installer',
    'vswhere.exe'
  );
  if (fs.existsSync(vswherePath)) {
    try {
      const out = execFileSync(
        vswherePath,
        [
          '-latest',
          '-products',
          '*',
          '-requires',
          'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
          '-property',
          'installationPath',
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }
      ).trim();
      const first = out.split(/\r?\n/)[0]?.trim();
      if (first && fs.existsSync(first)) return first;
    } catch {
      // Fall through to common paths
    }
    // Also check ARM64 VC tools component on ARM64 Windows hosts
    if (process.arch === 'arm64') {
      try {
        const out = execFileSync(
          vswherePath,
          [
            '-latest',
            '-products',
            '*',
            '-requires',
            'Microsoft.VisualStudio.Component.VC.Tools.ARM64',
            '-property',
            'installationPath',
          ],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }
        ).trim();
        const first = out.split(/\r?\n/)[0]?.trim();
        if (first && fs.existsSync(first)) return first;
      } catch {
        // Fall through
      }
    }
  }
  // Direct fallback scan for standard VS 2022/2019 BuildTools/Community/Professional/Enterprise installs
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  for (const base of [programFiles, programFilesX86]) {
    for (const year of ['2022', '2019']) {
      for (const edition of ['BuildTools', 'Community', 'Professional', 'Enterprise']) {
        const candidate = path.join(base, 'Microsoft Visual Studio', year, edition);
        const vcvars = path.join(candidate, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
        if (fs.existsSync(vcvars)) return candidate;
      }
    }
  }
  return null;
}

function hasMsvcLinkExeOnPath(pathEnv: string): boolean {
  if (process.platform !== 'win32') return true;
  for (const dir of pathEnv.split(path.delimiter).filter(Boolean)) {
    const lower = dir.toLowerCase();
    // Ignore GNU coreutils link.exe shipped with Git for Windows
    if (!lower.includes('\\microsoft visual studio\\') && !lower.includes('\\vc\\tools\\msvc\\')) {
      continue;
    }
    const candidate = path.join(dir, 'link.exe');
    if (fs.existsSync(candidate)) return true;
  }
  return false;
}

function loadWindowsMsvcEnv(
  vsInstallPath: string,
  targetTriple: string,
  baseEnv: NodeJS.ProcessEnv
): NodeJS.ProcessEnv | null {
  const isArm64 = targetTriple.toLowerCase().startsWith('aarch64');
  const scriptCandidates: { file: string; args: string }[] = isArm64
    ? [
        { file: path.join(vsInstallPath, 'VC', 'Auxiliary', 'Build', 'vcvarsarm64.bat'), args: '' },
        { file: path.join(vsInstallPath, 'Common7', 'Tools', 'VsDevCmd.bat'), args: '-arch=arm64 -host_arch=arm64' },
      ]
    : [
        { file: path.join(vsInstallPath, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat'), args: '' },
        { file: path.join(vsInstallPath, 'Common7', 'Tools', 'VsDevCmd.bat'), args: '-arch=x64 -host_arch=x64' },
      ];

  const chosen = scriptCandidates.find((c) => fs.existsSync(c.file));
  if (!chosen) return null;

  const tmpBat = path.join(os.tmpdir(), `gaism-vcvars-${process.pid}-${Date.now()}.cmd`);
  try {
    const callLine = chosen.args
      ? `call "${chosen.file}" ${chosen.args} >nul 2>&1`
      : `call "${chosen.file}" >nul 2>&1`;
    fs.writeFileSync(tmpBat, `@echo off\r\n${callLine}\r\nif errorlevel 1 exit /b 1\r\nset\r\n`, 'utf8');
    const out = execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', tmpBat], {
      encoding: 'utf8',
      env: baseEnv,
      timeout: 45_000,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const nextEnv: NodeJS.ProcessEnv = { ...baseEnv };
    for (const k of Object.keys(nextEnv)) {
      if (k.toLowerCase() === 'path') delete nextEnv[k];
    }
    let capturedPath = '';
    for (const line of out.split(/\r?\n/)) {
      const idx = line.indexOf('=');
      if (idx <= 0) continue;
      const key = line.slice(0, idx);
      const val = line.slice(idx + 1);
      if (key.toLowerCase() === 'path') {
        capturedPath = val;
      } else {
        nextEnv[key] = val;
      }
    }
    if (capturedPath) {
      nextEnv.PATH = capturedPath;
    } else if (baseEnv.PATH || baseEnv.Path) {
      nextEnv.PATH = baseEnv.PATH || baseEnv.Path;
    }
    return hasMsvcLinkExeOnPath(nextEnv.PATH || '') ? nextEnv : null;
  } catch {
    return null;
  } finally {
    try {
      if (fs.existsSync(tmpBat)) fs.unlinkSync(tmpBat);
    } catch {
      // Ignore cleanup failure
    }
  }
}

async function ensureWindowsMsvcToolchain(options: {
  targetTriple: string;
  baseEnv: NodeJS.ProcessEnv;
  workDir: string;
  onLog: (level: 'info' | 'command' | 'success' | 'warn' | 'error', message: string) => void;
}): Promise<NodeJS.ProcessEnv> {
  const { targetTriple, baseEnv, workDir, onLog } = options;
  if (process.platform !== 'win32') return baseEnv;

  const existingPath = baseEnv.PATH || baseEnv.Path || '';
  if (hasMsvcLinkExeOnPath(existingPath)) {
    return baseEnv;
  }

  let vsInstallPath = findWindowsVsInstallation();
  if (vsInstallPath) {
    const loaded = loadWindowsMsvcEnv(vsInstallPath, targetTriple, baseEnv);
    if (loaded) {
      onLog('success', `Loaded MSVC C++ Build Tools environment from ${vsInstallPath}.`);
      return loaded;
    }
  }

  const wingetBin = findWindowsWinget(existingPath);
  if (!wingetBin) {
    throw new Error(
      'Visual Studio C++ Build Tools (link.exe) are missing and winget was not found. Install "Desktop development with C++" from https://visualstudio.microsoft.com/visual-cpp-build-tools/ and retry.'
    );
  }

  onLog(
    'info',
    'Visual Studio C++ Build Tools (link.exe) not found; installing Microsoft.VisualStudio.2022.BuildTools via winget (approve the UAC prompt if shown)...'
  );
  onLog('command', '$ winget install --id Microsoft.VisualStudio.2022.BuildTools -e (VCTools workload)');
  const installCode = await runStreamingCommand(
    wingetBin,
    [
      'install',
      '--id',
      'Microsoft.VisualStudio.2022.BuildTools',
      '-e',
      '--accept-package-agreements',
      '--accept-source-agreements',
      '--override',
      '--passive --wait --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended',
    ],
    workDir,
    baseEnv,
    onLog,
    15 * 60 * 1000
  );
  if (installCode !== 0) {
    onLog('warn', `winget install Microsoft.VisualStudio.2022.BuildTools exited with code ${installCode}.`);
  }

  vsInstallPath = findWindowsVsInstallation();
  if (vsInstallPath) {
    const loaded = loadWindowsMsvcEnv(vsInstallPath, targetTriple, baseEnv);
    if (loaded) {
      onLog('success', `Installed and loaded MSVC C++ Build Tools from ${vsInstallPath}.`);
      return loaded;
    }
  }

  throw new Error(
    'Visual Studio C++ Build Tools (link.exe) could not be installed or located automatically. Install "Desktop development with C++" from https://visualstudio.microsoft.com/visual-cpp-build-tools/ and retry.'
  );
}

async function prepareAndVerifyTauriSidecars(options: {
  workDir: string;
  targetTriple: string;
  env: NodeJS.ProcessEnv;
  onLog: (level: 'info' | 'command' | 'success' | 'warn' | 'error', message: string) => void;
}): Promise<{ ok: boolean; error: string | null }> {
  const { workDir, targetTriple, env, onLog } = options;
  const confCandidates = ['src-tauri/tauri.conf.json', 'tauri.conf.json'];
  const relConf = confCandidates.find((c) => fs.existsSync(path.join(workDir, c)));
  if (!relConf) return { ok: true, error: null };

  const confPath = path.join(workDir, relConf);
  const confDir = path.dirname(confPath);
  const { externalBins, literalResources } = readTauriBundleEntries(confPath);
  if (externalBins.length === 0 && literalResources.length === 0) {
    return { ok: true, error: null };
  }

  const exeExt = process.platform === 'win32' ? '.exe' : '';
  const resolveSidecarPath = (entry: string) =>
    path.resolve(confDir, `${entry}-${targetTriple}${exeExt}`);
  const getMissingBins = () =>
    externalBins.filter((entry) => !fs.existsSync(resolveSidecarPath(entry)));

  const ensureExecBits = () => {
    if (process.platform === 'win32') return;
    for (const entry of externalBins) {
      const p = resolveSidecarPath(entry);
      if (fs.existsSync(p)) {
        try {
          fs.chmodSync(p, 0o755);
        } catch {
          // Ignore chmod error
        }
      }
    }
  };

  let missingBins = getMissingBins();
  const wrongArchNotes: string[] = [];

  // 1. Copy unsuffixed binaries if present; note other-arch binaries
  if (missingBins.length > 0) {
    for (const entry of missingBins) {
      const expected = resolveSidecarPath(entry);
      const unsuffixed = path.resolve(confDir, `${entry}${exeExt}`);
      if (fs.existsSync(unsuffixed) && fs.statSync(unsuffixed).isFile()) {
        fs.mkdirSync(path.dirname(expected), { recursive: true });
        fs.copyFileSync(unsuffixed, expected);
        onLog(
          'info',
          `Copied sidecar binary ${path.relative(workDir, unsuffixed)} -> ${path.relative(workDir, expected)}.`
        );
        continue;
      }
      const binDir = path.dirname(expected);
      const baseName = path.basename(entry);
      if (fs.existsSync(binDir)) {
        const siblings = fs
          .readdirSync(binDir)
          .filter((f) => f.startsWith(`${baseName}-`) && f !== path.basename(expected));
        if (siblings.length > 0) {
          wrongArchNotes.push(
            `found ${siblings.join(', ')} in ${path.relative(workDir, binDir)}/ but need ${path.basename(expected)}`
          );
        }
      }
    }
    missingBins = getMissingBins();
  }

  const findHostExecutable = (binName: string, pathEnv: string): string | null => {
    const exeName = process.platform === 'win32' && !binName.endsWith('.exe') ? `${binName}.exe` : binName;
    const lowerBin = binName.toLowerCase();
    const skipWindowsApps =
      process.platform === 'win32' &&
      (lowerBin === 'python' || lowerBin === 'python3' || lowerBin === 'python.exe' || lowerBin === 'python3.exe');
    for (const dir of pathEnv.split(path.delimiter).filter(Boolean)) {
      const lowerDir = dir.toLowerCase();
      if (skipWindowsApps && lowerDir.includes('\\microsoft\\windowsapps')) continue;
      const candidate = path.join(dir, exeName);
      try {
        if (!fs.existsSync(candidate)) continue;
        // Windows MSIX App Execution Aliases (e.g. WindowsApps\winget.exe) can fail realpathSync/statSync
        if (process.platform === 'win32' && lowerDir.includes('\\microsoft\\windowsapps')) {
          return candidate;
        }
        const real = fs.realpathSync(candidate);
        if (!fs.statSync(real).isFile()) continue;
        if (process.platform !== 'win32') {
          fs.accessSync(real, fs.constants.X_OK);
        }
        return real;
      } catch {
        // Continue searching
      }
    }
    return null;
  };

  const findRealWindowsPython = (pathEnv: string): { exe: string; dir: string; scriptsDir: string } | null => {
    if (process.platform !== 'win32') return null;
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';

    const checkExe = (exePath: string) => {
      if (exePath.toLowerCase().includes('\\microsoft\\windowsapps\\')) return null;
      try {
        if (!fs.existsSync(exePath)) return null;
        if (!fs.statSync(exePath).isFile()) return null;
        const dir = path.dirname(exePath);
        return { exe: exePath, dir, scriptsDir: path.join(dir, 'Scripts') };
      } catch {
        return null;
      }
    };

    // 1. Real python.exe already on PATH (skipping Store stub)
    for (const dir of pathEnv.split(path.delimiter).filter(Boolean)) {
      if (dir.toLowerCase().includes('\\microsoft\\windowsapps')) continue;
      const found = checkExe(path.join(dir, 'python.exe'));
      if (found) return found;
    }

    // 2. Common python.org / winget install roots (newest Python3* first)
    const searchRoots = [
      path.join(localAppData, 'Programs', 'Python'),
      programFiles,
      programFilesX86,
      'C:\\',
    ];
    const discovered: { versionKey: number; exe: string; dir: string; scriptsDir: string }[] = [];
    for (const root of searchRoots) {
      if (!fs.existsSync(root)) continue;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(root, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        const m = e.name.match(/^Python(\d)(\d{1,2})(?:-\d+)?$/i);
        if (!m) continue;
        const found = checkExe(path.join(root, e.name, 'python.exe'));
        if (found) {
          discovered.push({
            versionKey: parseInt(m[1], 10) * 100 + parseInt(m[2], 10),
            ...found,
          });
        }
      }
    }
    discovered.sort((a, b) => b.versionKey - a.versionKey);
    if (discovered.length > 0) {
      return { exe: discovered[0].exe, dir: discovered[0].dir, scriptsDir: discovered[0].scriptsDir };
    }
    return null;
  };

  const findWindowsGitBash = (pathEnv: string): string | null => {
    if (process.platform !== 'win32') return null;
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const candidates = [
      path.join(programFiles, 'Git', 'bin', 'bash.exe'),
      path.join(programFiles, 'Git', 'usr', 'bin', 'bash.exe'),
      path.join(programFilesX86, 'Git', 'bin', 'bash.exe'),
      path.join(localAppData, 'Programs', 'Git', 'bin', 'bash.exe'),
    ];
    const gitExe = findHostExecutable('git', pathEnv);
    if (gitExe) {
      const gitDir = path.dirname(gitExe);
      candidates.push(
        path.resolve(gitDir, '..', 'bin', 'bash.exe'),
        path.resolve(gitDir, '..', 'usr', 'bin', 'bash.exe'),
        path.resolve(gitDir, '..', '..', 'bin', 'bash.exe')
      );
    }
    for (const c of candidates) {
      try {
        if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
      } catch {
        // Continue
      }
    }
    // Check PATH only if it's NOT the WSL bash stub in System32 or WindowsApps
    for (const dir of pathEnv.split(path.delimiter).filter(Boolean)) {
      const lower = dir.toLowerCase();
      if (lower.includes('\\system32') || lower.includes('\\windowsapps')) continue;
      const candidate = path.join(dir, 'bash.exe');
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // Continue
      }
    }
    return null;
  };

  const findWindowsWingetPackageExe = (binName: string): string | null => {
    if (process.platform !== 'win32') return null;
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const targetExe = (binName.toLowerCase().endsWith('.exe') ? binName : `${binName}.exe`).toLowerCase();
    const roots = [
      path.join(localAppData, 'Microsoft', 'WinGet', 'Links'),
      path.join(localAppData, 'Microsoft', 'WinGet', 'Packages'),
    ];
    const search = (dir: string, depth: number): string | null => {
      if (depth > 5 || !fs.existsSync(dir)) return null;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return null;
      }
      for (const e of entries) {
        if ((e.isFile() || e.isSymbolicLink()) && e.name.toLowerCase() === targetExe) {
          const full = path.join(dir, e.name);
          try {
            if (fs.statSync(full).isFile()) return full;
          } catch {
            // Ignore broken link
          }
        }
      }
      if (depth < 5) {
        for (const e of entries) {
          if (e.isDirectory()) {
            const found = search(path.join(dir, e.name), depth + 1);
            if (found) return found;
          }
        }
      }
      return null;
    };
    for (const root of roots) {
      const found = search(root, 0);
      if (found) return found;
    }
    return null;
  };

  const BREW_FORMULAS: Record<string, string> = {
    ffmpeg: 'ffmpeg',
    ffprobe: 'ffmpeg',
    'git-lfs': 'git-lfs',
    sox: 'sox',
    'yt-dlp': 'yt-dlp',
    jq: 'jq',
    rg: 'ripgrep',
    magick: 'imagemagick',
    convert: 'imagemagick',
    cloudflared: 'cloudflared',
    deno: 'deno',
    sqlite3: 'sqlite',
  };

  const WINGET_PACKAGES: Record<string, string> = {
    ffmpeg: 'Gyan.FFmpeg',
    ffprobe: 'Gyan.FFmpeg',
    'git-lfs': 'GitHub.GitLFS',
    sox: 'ChrisBagwell.SoX',
    'yt-dlp': 'yt-dlp.yt-dlp',
    jq: 'jqlang.jq',
    rg: 'BurntSushi.ripgrep.MSVC',
    magick: 'ImageMagick.ImageMagick',
    cloudflared: 'Cloudflare.cloudflared',
    deno: 'DenoLand.Deno',
    sqlite3: 'SQLite.SQLite',
  };

  const copyHostSidecarIfAvailable = (entry: string, pathEnv: string): boolean => {
    const baseName = path.basename(entry);
    const resolved =
      findHostExecutable(baseName, pathEnv) ||
      (process.platform === 'win32' ? findWindowsWingetPackageExe(baseName) : null);
    if (!resolved) return false;
    const expected = resolveSidecarPath(entry);
    fs.mkdirSync(path.dirname(expected), { recursive: true });
    fs.copyFileSync(resolved, expected);
    if (process.platform !== 'win32') {
      fs.chmodSync(expected, 0o755);
    }
    onLog(
      'success',
      `Copied host binary ${resolved} -> ${path.relative(workDir, expected)}.`
    );
    return true;
  };

  // 2. Auto-run any matching sidecar/backend/binaries scripts from package.json, scripts/, or src-tauri/
  const sidecarEnv: NodeJS.ProcessEnv = {
    ...env,
    TAURI_ENV_TARGET_TRIPLE: targetTriple,
    RUST_TARGET_TRIPLE: targetTriple,
    CARGO_TARGET_TRIPLE: targetTriple,
  };
  const ranScripts: string[] = [];
  const skippedNotes: string[] = [];
  const pkgScriptsFound: string[] = [];

  if (missingBins.length > 0) {
    const basenames = missingBins.map((e) => path.basename(e).toLowerCase());
    const pkgPath = path.join(workDir, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
          scripts?: Record<string, string>;
        };
        const scripts = pkg.scripts || {};
        pkgScriptsFound.push(...Object.keys(scripts));
        const excluded = new Set([
          'dev',
          'build',
          'preview',
          'start',
          'desktop:start',
          'desktop:build',
          'lint',
          'test',
          'format',
        ]);
        const namePattern =
          /^(?:build|compile|bundle|make|prepare|package|fetch|download|setup|copy)[:_-]?(?:sidecar|backend|server|bin|binary|binaries|sidecars|tauri[-_]?bin|ffmpeg|git[-_]?lfs)$/i;
        const candidateScripts = Object.entries(scripts).filter(([name, cmd]) => {
          if (excluded.has(name) || typeof cmd !== 'string') return false;
          if (/\btauri\s+(?:build|dev)\b/i.test(cmd)) return false;
          if (namePattern.test(name)) return true;
          const lower = cmd.toLowerCase();
          return (
            basenames.some((b) => lower.includes(b)) ||
            lower.includes('src-tauri/binaries') ||
            lower.includes('externalbin') ||
            lower.includes('print host-tuple') ||
            lower.includes('target_triple')
          );
        });

        for (const [scriptName] of candidateScripts) {
          onLog(
            'info',
            `Missing Tauri sidecar (${missingBins.join(', ')}); running script "${scriptName}"...`
          );
          onLog('command', `$ npm run ${scriptName}`);
          ranScripts.push(`npm run ${scriptName}`);
          const cmd = resolveNpmCommand(['run', scriptName]);
          const code = await runStreamingCommand(cmd.cmd, cmd.args, workDir, sidecarEnv, onLog, 6 * 60 * 1000);
          if (code !== 0) {
            onLog('warn', `Sidecar script "${scriptName}" exited with code ${code}.`);
          }
          missingBins = getMissingBins();
          if (missingBins.length === 0) break;
        }
      } catch {
        // Ignore unreadable package.json
      }
    }
  }

  const discoveredScriptFiles: string[] = [];
  if (missingBins.length > 0) {
    const basenames = missingBins.map((e) => path.basename(e).toLowerCase());
    const scriptNameRe =
      /(?:sidecar|backend|server|binar(?:y|ies)|sidecars|prepare[-_]?tauri|fetch[-_]?bin|setup[-_]?bin|bundle[-_]?server)/i;
    const scanDirs = ['scripts', 'src-tauri', ''];
    const seenScripts = new Set<string>();
    const candidateFiles: string[] = [];

    for (const relDir of scanDirs) {
      const absDir = relDir ? path.join(workDir, relDir) : workDir;
      if (!fs.existsSync(absDir)) continue;
      for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        if (!/\.(?:sh|ps1|bat|cmd|mjs|js|cjs|py)$/i.test(entry.name)) continue;
        if (/^(?:vite\.config|eslint\.config|postcss\.config|tailwind\.config|build-desktop\.sh)$/i.test(entry.name)) {
          continue;
        }
        const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
        if (seenScripts.has(relPath)) continue;
        let matches = scriptNameRe.test(entry.name);
        if (!matches) {
          try {
            const snippet = fs.readFileSync(path.join(absDir, entry.name), 'utf8').slice(0, 8192).toLowerCase();
            matches =
              basenames.some((b) => snippet.includes(b)) ||
              snippet.includes('src-tauri/binaries') ||
              snippet.includes('externalbin');
          } catch {
            matches = false;
          }
        }
        if (matches) {
          seenScripts.add(relPath);
          candidateFiles.push(relPath);
        }
      }
    }
    // Prefer native Windows scripts (.ps1/.bat/.cmd) before .sh on Windows
    if (process.platform === 'win32') {
      const rank = (p: string) =>
        p.endsWith('.ps1') ? 0 : /\.(?:bat|cmd)$/i.test(p) ? 1 : /\.(?:mjs|js|cjs)$/i.test(p) ? 2 : p.endsWith('.py') ? 3 : 4;
      candidateFiles.sort((a, b) => rank(a) - rank(b));
    }
    discoveredScriptFiles.push(...candidateFiles);

    // Ensure real Python is at the front of PATH (shadowing Windows Store alias) if any sidecar script uses Python/PyInstaller
    if (process.platform === 'win32' && candidateFiles.length > 0) {
      const prependPython = (py: { exe: string; dir: string; scriptsDir: string }) => {
        const rawPath = sidecarEnv.PATH || sidecarEnv.Path || '';
        const existing = rawPath.split(path.delimiter).filter(Boolean);
        const dirs = [py.dir, py.scriptsDir].filter((d) => fs.existsSync(d));
        const deduped = Array.from(new Set([...dirs, ...existing]));
        for (const k of Object.keys(sidecarEnv)) {
          if (k.toLowerCase() === 'path') delete sidecarEnv[k];
        }
        sidecarEnv.PATH = deduped.join(path.delimiter);
        sidecarEnv.PYTHON = py.exe;
      };
      let realPy = findRealWindowsPython(sidecarEnv.PATH || '');
      if (realPy) {
        prependPython(realPy);
      } else {
        const scriptsNeedPython = candidateFiles.some((relScript) => {
          if (relScript.endsWith('.py')) return true;
          try {
            const text = fs.readFileSync(path.join(workDir, relScript), 'utf8').slice(0, 16384);
            return /\b(?:python3?|pyinstaller|requirements\.txt|pip)\b/i.test(text);
          } catch {
            return false;
          }
        });
        if (scriptsNeedPython) {
          const wingetForPy = findWindowsWinget(sidecarEnv.PATH || '');
          if (wingetForPy) {
            onLog('info', 'Python 3 is required by the sidecar build script; auto-installing Python 3.12 via winget...');
            onLog('command', '$ winget install --id Python.Python.3.12 -e --scope user');
            ranScripts.push('winget install Python.Python.3.12');
            let pyInstallCode = await runStreamingCommand(
              wingetForPy,
              ['install', '--id', 'Python.Python.3.12', '-e', '--scope', 'user', '--accept-package-agreements', '--accept-source-agreements', '--silent'],
              workDir,
              sidecarEnv,
              onLog,
              6 * 60 * 1000
            );
            realPy = findRealWindowsPython(sidecarEnv.PATH || '');
            if (!realPy && pyInstallCode !== 0) {
              pyInstallCode = await runStreamingCommand(
                wingetForPy,
                ['install', '--id', 'Python.Python.3.12', '-e', '--accept-package-agreements', '--accept-source-agreements', '--silent'],
                workDir,
                sidecarEnv,
                onLog,
                6 * 60 * 1000
              );
              realPy = findRealWindowsPython(sidecarEnv.PATH || '');
            }
            if (realPy) {
              prependPython(realPy);
              onLog('success', `Python ready at ${realPy.exe}.`);
            } else {
              onLog('warn', `winget install Python.Python.3.12 exited with code ${pyInstallCode} and python.exe was not detected.`);
            }
          } else {
            onLog('warn', 'Python 3 is required by the sidecar build script, but winget was not found to install it.');
            skippedNotes.push('Python 3 not installed');
          }
        }
      }
    }

    for (const relScript of candidateFiles) {
      const fullScript = path.join(workDir, relScript);
      let code: number;
      if (relScript.endsWith('.sh')) {
        if (process.platform !== 'win32') {
          fs.chmodSync(fullScript, 0o755);
          onLog('info', `Found sidecar builder script ${relScript}; executing before Tauri build...`);
          onLog('command', `$ bash ${relScript}`);
          ranScripts.push(relScript);
          code = await runStreamingCommand('bash', [fullScript], workDir, sidecarEnv, onLog, 6 * 60 * 1000);
        } else {
          const gitBash = findWindowsGitBash(sidecarEnv.PATH || '');
          if (!gitBash) {
            onLog('warn', `Skipped ${relScript}: Git Bash was not found on Windows.`);
            skippedNotes.push(`skipped ${relScript} (Git Bash not found)`);
            continue;
          }
          onLog('info', `Found sidecar builder script ${relScript}; executing via Git Bash...`);
          onLog('command', `$ bash ${relScript}`);
          ranScripts.push(relScript);
          code = await runStreamingCommand(gitBash, [relScript], workDir, sidecarEnv, onLog, 6 * 60 * 1000);
        }
      } else if (relScript.endsWith('.ps1') && process.platform === 'win32') {
        const psBin = path.join(
          process.env.SystemRoot || 'C:\\Windows',
          'System32',
          'WindowsPowerShell',
          'v1.0',
          'powershell.exe'
        );
        const psCmd = fs.existsSync(psBin) ? psBin : 'powershell.exe';
        onLog('info', `Found sidecar builder script ${relScript}; executing via PowerShell...`);
        onLog('command', `$ powershell -File ${relScript}`);
        ranScripts.push(relScript);
        code = await runStreamingCommand(
          psCmd,
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', fullScript],
          workDir,
          sidecarEnv,
          onLog,
          6 * 60 * 1000
        );
      } else if (/\.(?:bat|cmd)$/i.test(relScript) && process.platform === 'win32') {
        onLog('info', `Found sidecar builder script ${relScript}; executing before Tauri build...`);
        onLog('command', `$ cmd /c ${relScript}`);
        ranScripts.push(relScript);
        code = await runStreamingCommand(
          process.env.ComSpec || 'cmd.exe',
          ['/d', '/c', fullScript],
          workDir,
          sidecarEnv,
          onLog,
          6 * 60 * 1000
        );
      } else if (/\.(?:mjs|js|cjs)$/i.test(relScript)) {
        const systemNode = process.versions.electron
          ? resolveNodeBinary(sidecarEnv.PATH || '')
          : null;
        const nodeCmd = systemNode || process.execPath;
        const nodeEnv: NodeJS.ProcessEnv =
          process.versions.electron && !systemNode
            ? { ...sidecarEnv, ELECTRON_RUN_AS_NODE: '1' }
            : sidecarEnv;
        onLog('info', `Found sidecar builder script ${relScript}; executing before Tauri build...`);
        onLog('command', `$ node ${relScript}`);
        ranScripts.push(relScript);
        code = await runStreamingCommand(nodeCmd, [fullScript], workDir, nodeEnv, onLog, 6 * 60 * 1000);
      } else if (relScript.endsWith('.py')) {
        const pyBin = findHostExecutable('python3', sidecarEnv.PATH || '') || findHostExecutable('python', sidecarEnv.PATH || '');
        if (!pyBin) {
          onLog('warn', `Skipped ${relScript}: python3 is not available on this host.`);
          skippedNotes.push(`skipped ${relScript} (python not found)`);
          continue;
        }
        onLog('info', `Found sidecar builder script ${relScript}; executing before Tauri build...`);
        onLog('command', `$ python3 ${relScript}`);
        ranScripts.push(relScript);
        code = await runStreamingCommand(pyBin, [fullScript], workDir, sidecarEnv, onLog, 6 * 60 * 1000);
      } else {
        continue;
      }
      if (code !== 0) {
        onLog('warn', `Script ${relScript} exited with code ${code}.`);
      }
      missingBins = getMissingBins();
      if (missingBins.length === 0) break;
    }
  }

  // 3. Build matching nested Rust Cargo crates (including Cargo workspace members)
  if (missingBins.length > 0) {
    const cargoSkipDirs = new Set(['node_modules', 'target', 'dist', '.git', 'release', 'icons', 'binaries']);
    const cargoTomls: string[] = [];
    const seenTomls = new Set<string>();
    const addCargoToml = (relDir: string) => {
      const tomlPath = relDir ? path.join(workDir, relDir, 'Cargo.toml') : path.join(workDir, 'Cargo.toml');
      if (seenTomls.has(tomlPath) || !fs.existsSync(tomlPath)) return;
      seenTomls.add(tomlPath);
      cargoTomls.push(tomlPath);
    };
    for (const priorityDir of ['backend', 'sidecar', 'server', 'src-tauri/backend', 'src-tauri/sidecar', 'src-tauri', '']) {
      addCargoToml(priorityDir);
    }
    const scanCargoDirs = (dir: string, depth: number) => {
      if (depth > 3 || !fs.existsSync(dir)) return;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (!e.isDirectory() || cargoSkipDirs.has(e.name)) continue;
        const sub = path.join(dir, e.name);
        const toml = path.join(sub, 'Cargo.toml');
        if (fs.existsSync(toml) && !seenTomls.has(toml)) {
          seenTomls.add(toml);
          cargoTomls.push(toml);
        }
        scanCargoDirs(sub, depth + 1);
      }
    };
    scanCargoDirs(workDir, 0);

    const cargoBin = findHostExecutable('cargo', sidecarEnv.PATH || '');
    if (cargoBin) {
      for (const cargoTomlPath of cargoTomls) {
        let cargoText = '';
        try {
          cargoText = fs.readFileSync(cargoTomlPath, 'utf8');
        } catch {
          continue;
        }
        const crateDir = path.dirname(cargoTomlPath);
        const relCrateDir = path.relative(workDir, crateDir).replace(/\\/g, '/') || '.';
        const dirBase = path.basename(crateDir).toLowerCase();
        const matched = missingBins.filter((entry) => {
          const base = path.basename(entry);
          const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const nameRe = new RegExp(`^\\s*name\\s*=\\s*["']${escaped}["']`, 'm');
          return nameRe.test(cargoText) || dirBase === base.toLowerCase();
        });
        if (matched.length === 0) continue;

        const copyBuiltMatches = () => {
          for (const entry of matched) {
            const base = path.basename(entry);
            const candidates = [
              path.join(crateDir, 'target', 'release', `${base}${exeExt}`),
              path.join(crateDir, 'target', targetTriple, 'release', `${base}${exeExt}`),
              path.join(workDir, 'target', 'release', `${base}${exeExt}`),
              path.join(workDir, 'target', targetTriple, 'release', `${base}${exeExt}`),
              path.join(confDir, 'target', 'release', `${base}${exeExt}`),
              path.join(confDir, 'target', targetTriple, 'release', `${base}${exeExt}`),
            ];
            const built = candidates.find((c) => fs.existsSync(c));
            if (built) {
              const dest = resolveSidecarPath(entry);
              fs.mkdirSync(path.dirname(dest), { recursive: true });
              fs.copyFileSync(built, dest);
              if (process.platform !== 'win32') fs.chmodSync(dest, 0o755);
              onLog('success', `Copied built Rust sidecar -> ${path.relative(workDir, dest)}.`);
            }
          }
        };

        // Check if already compiled in target/release before invoking cargo
        copyBuiltMatches();
        missingBins = getMissingBins();
        if (missingBins.length === 0) break;

        for (const entry of matched) {
          const base = path.basename(entry);
          if (fs.existsSync(resolveSidecarPath(entry))) continue;
          const relToml = path.relative(workDir, cargoTomlPath).replace(/\\/g, '/');
          onLog('info', `Building Rust sidecar "${base}" from ${relToml}...`);
          onLog('command', `$ cargo build --release --manifest-path ${relToml} --bin ${base}`);
          ranScripts.push(`cargo build (${relCrateDir})`);
          let code = await runStreamingCommand(
            cargoBin,
            ['build', '--release', '--manifest-path', cargoTomlPath, '--bin', base],
            workDir,
            sidecarEnv,
            onLog,
            8 * 60 * 1000
          );
          if (code !== 0) {
            code = await runStreamingCommand(
              cargoBin,
              ['build', '--release', '--manifest-path', cargoTomlPath],
              workDir,
              sidecarEnv,
              onLog,
              8 * 60 * 1000
            );
          }
          if (code === 0) {
            copyBuiltMatches();
          }
        }
        missingBins = getMissingBins();
        if (missingBins.length === 0) break;
      }
    }
  }

  // 4. Copy matching system/package-manager CLI sidecars (e.g. ffmpeg, git-lfs) and auto-install via brew (macOS) or winget (Windows)
  if (missingBins.length > 0) {
    const installedViaBrew = new Set<string>();
    const installedViaWinget = new Set<string>();
    const brewBin = process.platform === 'darwin' ? findHostExecutable('brew', sidecarEnv.PATH || '') : null;
    const wingetBin = process.platform === 'win32' ? findWindowsWinget(sidecarEnv.PATH || '') : null;

    for (const entry of [...missingBins]) {
      const baseName = path.basename(entry);
      if (copyHostSidecarIfAvailable(entry, sidecarEnv.PATH || '')) {
        continue;
      }
      const lowerBase = baseName.toLowerCase();
      const formula = BREW_FORMULAS[lowerBase];
      if (brewBin && formula && !installedViaBrew.has(formula)) {
        installedViaBrew.add(formula);
        onLog('info', `Sidecar "${baseName}" not found on host; installing "${formula}" via Homebrew...`);
        onLog('command', `$ brew install ${formula}`);
        ranScripts.push(`brew install ${formula}`);
        const brewEnv: NodeJS.ProcessEnv = {
          ...sidecarEnv,
          HOMEBREW_NO_AUTO_UPDATE: '1',
          HOMEBREW_NO_INSTALL_CLEANUP: '1',
          NONINTERACTIVE: '1',
        };
        const code = await runStreamingCommand(brewBin, ['install', formula], workDir, brewEnv, onLog, 6 * 60 * 1000);
        if (code !== 0) {
          onLog('warn', `brew install ${formula} exited with code ${code}.`);
        } else {
          copyHostSidecarIfAvailable(entry, sidecarEnv.PATH || '');
        }
        continue;
      }

      const wingetPkg = WINGET_PACKAGES[lowerBase];
      if (wingetBin && wingetPkg && !installedViaWinget.has(wingetPkg)) {
        installedViaWinget.add(wingetPkg);
        onLog('info', `Sidecar "${baseName}" not found on host; installing "${wingetPkg}" via winget...`);
        onLog('command', `$ winget install --id ${wingetPkg} -e`);
        ranScripts.push(`winget install ${wingetPkg}`);
        const code = await runStreamingCommand(
          wingetBin,
          ['install', '--id', wingetPkg, '-e', '--accept-package-agreements', '--accept-source-agreements', '--silent'],
          workDir,
          sidecarEnv,
          onLog,
          6 * 60 * 1000
        );
        if (code !== 0) {
          onLog('warn', `winget install ${wingetPkg} exited with code ${code}.`);
        }
        copyHostSidecarIfAvailable(entry, sidecarEnv.PATH || '');
      }
    }
    missingBins = getMissingBins();
  }

  ensureExecBits();

  const missingResources = literalResources.filter((resPath) => {
    const resolved = path.resolve(confDir, resPath);
    return !fs.existsSync(resolved);
  });

  if (missingBins.length > 0 || missingResources.length > 0) {
    const parts: string[] = [];
    if (missingBins.length > 0) {
      const expectedList = missingBins
        .map((e) => path.relative(workDir, resolveSidecarPath(e)))
        .join(', ');
      parts.push(`Missing Tauri sidecar binary (${targetTriple}): ${expectedList}`);
    }
    if (missingResources.length > 0) {
      const resList = missingResources
        .map((r) => path.relative(workDir, path.resolve(confDir, r)))
        .join(', ');
      parts.push(`Missing Tauri resource file(s): ${resList}`);
    }
    const extra: string[] = [];
    if (wrongArchNotes.length > 0) extra.push(wrongArchNotes.join('; '));
    if (ranScripts.length > 0) extra.push(`ran: ${ranScripts.join(', ')}`);
    if (skippedNotes.length > 0) extra.push(skippedNotes.join(', '));
    const detail = extra.length > 0 ? ` (${extra.join(' · ')})` : '';
    if (pkgScriptsFound.length > 0 || discoveredScriptFiles.length > 0) {
      onLog(
        'info',
        `Workspace scripts detected — package.json: [${pkgScriptsFound.join(', ')}]${
          discoveredScriptFiles.length > 0 ? ` · files: [${discoveredScriptFiles.join(', ')}]` : ''
        }`
      );
    }
    return {
      ok: false,
      error: `${parts.join('. ')}${detail}. Include the prebuilt binary for ${targetTriple} in your ZIP or add a build:backend / build:sidecar script to package.json. If the app does not require a Rust sidecar, switch to "Use Electron instead".`,
    };
  }

  if (externalBins.length > 0) {
    onLog('success', `Verified Tauri sidecar binaries for ${targetTriple}.`);
  }
  return { ok: true, error: null };
}

function extractTauriBuildError(lines: string[], exitCode: number): string {
  const priorityPatterns = [
    /linker\s+[`'"]?link\.exe[`'"]?\s+not found/i,
    /error:\s+linker\s+.+/i,
    /resource path .+ doesn't exist/i,
    /error\[E\d+\]:?.*/i,
    /could not find .+/i,
    /cannot find .+/i,
    /no such file or directory.*/i,
    /linker .+ failed/i,
    /error:\s+(?!failed to run custom build command).+/i,
    /missing .+/i,
  ];
  for (const pat of priorityPatterns) {
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (!line) continue;
      if (/^Error failed to build app/i.test(line)) continue;
      if (/^failed to build app/i.test(line)) continue;
      if (pat.test(line)) {
        return `tauri build failed: ${line}`;
      }
    }
  }
  return `tauri build exited with code ${exitCode}.`;
}

export async function compileTauriNativeTargets(options: {
  buildId: string;
  config: BuildConfig;
  environment: EnvironmentReport;
  outZip: JSZip;
  workDir: string;
  tauriVersion: 'v1' | 'v2';
  onLog: (level: 'info' | 'command' | 'success' | 'warn' | 'error', message: string) => void;
}): Promise<NativeCompileResult> {
  const { buildId, config, environment, outZip, workDir, tauriVersion, onLog } = options;

  const compilableTargets: TargetId[] = [];
  const skippedTargets: SkippedCompileTarget[] = [];

  for (const tid of config.targets) {
    const info = environment.targets.find((t) => t.id === tid);
    if (tid === 'mac-dmg' && environment.platform !== 'darwin') {
      skippedTargets.push({
        targetId: tid,
        label: info?.label || tid,
        reason: 'macOS .dmg Tauri compilation requires running on macOS.',
      });
    } else if (tid === 'win-portable' && environment.platform !== 'win32') {
      skippedTargets.push({
        targetId: tid,
        label: info?.label || tid,
        reason: 'Windows Tauri installer compilation requires running on Windows.',
      });
    } else if (tid === 'linux-appimage' && environment.platform !== 'linux') {
      skippedTargets.push({
        targetId: tid,
        label: info?.label || tid,
        reason: 'Linux Tauri .AppImage compilation requires Linux or Dockerfile.build.',
      });
    } else {
      compilableTargets.push(tid);
    }
  }

  for (const skipped of skippedTargets) {
    onLog('warn', `Skipped ${skipped.label}: ${skipped.reason}`);
  }

  if (compilableTargets.length === 0) {
    return {
      artifacts: [],
      storedFiles: [],
      skippedTargets,
      compileError: null,
    };
  }

  const { binDir } = resolveToolchainPaths();
  const canAutoInstallRust = !isRestrictedCloudHost();
  const rustState = await ensureRustToolchain({
    allowInstall: canAutoInstallRust,
    extraDirs: [binDir],
    onLog,
  });

  if (!rustState.ready) {
    const reason =
      rustState.error ||
      'Rust toolchain (rustc/cargo) is not installed on this host. Download the prepared Tauri source bundle and run ./build-desktop.sh (auto-installs rustup) or build with Dockerfile.build.';
    onLog('warn', reason);
    return {
      artifacts: [],
      storedFiles: [],
      skippedTargets: compilableTargets.map((tid) => ({
        targetId: tid,
        label: environment.targets.find((t) => t.id === tid)?.label || tid,
        reason,
      })),
      compileError: null,
    };
  }

  if (environment.platform === 'linux') {
    const webkitBin = environment.binaries.find((b) => b.id === 'webkit2gtk');
    if (!webkitBin || webkitBin.status !== 'ready') {
      const reason =
        'Linux WebKit2GTK 4.1 headers are missing. Run ./build-desktop.sh to install them or build with the generated Tauri Dockerfile.build.';
      onLog('warn', reason);
      return {
        artifacts: [],
        storedFiles: [],
        skippedTargets: compilableTargets.map((tid) => ({
          targetId: tid,
          label: environment.targets.find((t) => t.id === tid)?.label || tid,
          reason,
        })),
        compileError: null,
      };
    }
  }

  const sanitizedRustEnv: NodeJS.ProcessEnv = getRustEnv([binDir]);
  delete sanitizedRustEnv.NODE_ENV;
  delete sanitizedRustEnv.APP_ROOT;
  delete sanitizedRustEnv.PORT;
  delete sanitizedRustEnv.HOST;
  delete sanitizedRustEnv.ELECTRON_RUN_AS_NODE;
  delete sanitizedRustEnv.npm_config_omit;
  delete sanitizedRustEnv.npm_config_only;
  delete sanitizedRustEnv.npm_config_production;
  delete sanitizedRustEnv.NPM_CONFIG_OMIT;
  delete sanitizedRustEnv.NPM_CONFIG_ONLY;
  delete sanitizedRustEnv.NPM_CONFIG_PRODUCTION;

  try {
    onLog('info', `Writing Tauri ${tauriVersion} workspace to disk for native compilation...`);
    await writeZipWorkspaceToDisk(outZip, workDir);

    const installCmd = resolveNpmCommand([
      'install',
      '--include=dev',
      '--no-audit',
      '--no-fund',
      '--loglevel=error',
    ]);
    onLog('command', '$ npm install --include=dev');
    let installCode = await runStreamingCommand(
      installCmd.cmd,
      installCmd.args,
      workDir,
      sanitizedRustEnv,
      onLog
    );
    if (installCode !== 0) {
      onLog('warn', 'npm install failed; retrying with --legacy-peer-deps...');
      const retryCmd = resolveNpmCommand([
        'install',
        '--include=dev',
        '--legacy-peer-deps',
        '--no-audit',
        '--no-fund',
        '--loglevel=error',
      ]);
      installCode = await runStreamingCommand(
        retryCmd.cmd,
        retryCmd.args,
        workDir,
        sanitizedRustEnv,
        onLog
      );
      if (installCode !== 0) {
        throw new Error(`npm install exited with code ${installCode}.`);
      }
    }

    const targetTriple = detectRustHostTriple(rustState.rustcPath, sanitizedRustEnv);
    const buildEnvWithMsvc = await ensureWindowsMsvcToolchain({
      targetTriple,
      baseEnv: sanitizedRustEnv,
      workDir,
      onLog,
    });
    const sidecarCheck = await prepareAndVerifyTauriSidecars({
      workDir,
      targetTriple,
      env: buildEnvWithMsvc,
      onLog,
    });
    if (!sidecarCheck.ok) {
      throw new Error(sidecarCheck.error || 'Required Tauri sidecar binary is missing.');
    }

    const bundles = compilableTargets.map((t) =>
      t === 'mac-dmg' ? 'dmg' : t === 'linux-appimage' ? 'appimage' : 'nsis'
    );
    const uniqueBundles = Array.from(new Set(bundles)).join(',');
    const tauriCliCandidates = [
      path.join(workDir, 'node_modules', '@tauri-apps', 'cli', 'tauri.js'),
      path.join(workDir, 'node_modules', '@tauri-apps', 'cli', 'bin', 'tauri.js'),
      path.join(process.cwd(), 'node_modules', '@tauri-apps', 'cli', 'tauri.js'),
    ];
    const tauriCliJs = tauriCliCandidates.find((c) => fs.existsSync(c)) || null;

    const capturedLines: string[] = [];
    const onTauriLog = (level: 'info' | 'command' | 'warn' | 'error', line: string) => {
      capturedLines.push(line);
      if (capturedLines.length > 400) capturedLines.shift();
      onLog(level, line);
    };

    // Setting CI=true makes Tauri's macOS bundle_dmg.sh pass --skip-jenkins,
    // preventing Finder from popping open the mounted .dmg window during compilation.
    const tauriBaseEnv: NodeJS.ProcessEnv = {
      ...buildEnvWithMsvc,
      CI: 'true',
    };

    onLog('command', `$ tauri build --bundles ${uniqueBundles}`);
    let tauriCode: number;
    if (tauriCliJs) {
      const systemNode = process.versions.electron
        ? resolveNodeBinary(tauriBaseEnv.PATH || '')
        : null;
      const nodeCmd = systemNode || process.execPath;
      const tauriEnv: NodeJS.ProcessEnv =
        process.versions.electron && !systemNode
          ? { ...tauriBaseEnv, ELECTRON_RUN_AS_NODE: '1' }
          : tauriBaseEnv;
      tauriCode = await runStreamingCommand(
        nodeCmd,
        [tauriCliJs, 'build', '--bundles', uniqueBundles],
        workDir,
        tauriEnv,
        onTauriLog,
        12 * 60 * 1000
      );
    } else {
      const tauriCmd = resolveNpmCommand(['exec', '--', 'tauri', 'build', '--bundles', uniqueBundles]);
      tauriCode = await runStreamingCommand(
        tauriCmd.cmd,
        tauriCmd.args,
        workDir,
        tauriBaseEnv,
        onTauriLog,
        12 * 60 * 1000
      );
    }
    if (tauriCode !== 0) {
      throw new Error(extractTauriBuildError(capturedLines, tauriCode));
    }

    const bundleDir = path.join(workDir, 'src-tauri', 'target', 'release', 'bundle');
    const binaryPaths = findTauriCompiledBinaries(bundleDir);
    if (binaryPaths.length === 0) {
      throw new Error('tauri build finished without producing an installer binary.');
    }

    const buildOutDir = path.join(ARTIFACT_ROOT, buildId);
    fs.mkdirSync(buildOutDir, { recursive: true });
    const storedFiles: StoredArtifactFile[] = [];
    const artifacts: CompiledArtifact[] = [];

    for (const srcPath of binaryPaths) {
      const fileName = path.basename(srcPath);
      const ext = path.extname(fileName);
      const artifactId = crypto.randomBytes(8).toString('hex');
      const destPath = path.join(buildOutDir, fileName);
      copyFileWithRetrySync(srcPath, destPath);
      if (ext.toLowerCase() === '.appimage') {
        fs.chmodSync(destPath, 0o755);
      } else if (process.platform === 'darwin' && ext.toLowerCase() === '.dmg') {
        try {
          execFileSync('xattr', ['-cr', destPath], { stdio: 'ignore' });
        } catch {
          // Ignore if no extended attributes exist
        }
      }
      const stat = fs.statSync(destPath);
      const targetId = inferTargetId(fileName, compilableTargets);
      storedFiles.push({
        id: artifactId,
        targetId,
        fileName,
        extension: ext,
        contentType: getContentTypeForExt(ext),
        sizeBytes: stat.size,
        filePath: destPath,
      });
      artifacts.push({
        id: artifactId,
        targetId,
        fileName,
        extension: ext,
        sizeBytes: stat.size,
        downloadUrl: `/api/builds/${buildId}/artifacts/${artifactId}`,
      });
      onLog('success', `Compiled native Tauri executable: ${fileName} (${Math.round(stat.size / 1024)} KB)`);
    }

    return {
      artifacts,
      storedFiles,
      skippedTargets,
      compileError: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Native Tauri compilation failed.';
    onLog('error', `Native Tauri compilation stopped: ${message}`);
    return {
      artifacts: [],
      storedFiles: [],
      skippedTargets,
      compileError: message,
    };
  }
}
