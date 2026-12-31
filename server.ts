import express, { type Request, type Response } from 'express';
import multer from 'multer';
import JSZip from 'jszip';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import dotenv from 'dotenv';
import {
  probeEnvironment,
  runStartupBootstrap,
} from './server/environment.ts';
import {
  compileNativeTargets,
  compileTauriNativeTargets,
  getStoredArtifact,
  getStoredBuild,
  registerBuildOutput,
} from './server/nativeBuilder.ts';
import {
  createDefaultAppIconPng,
  generateIconBundle,
  prepareIconToRecommendedPng,
} from './server/iconConverter.ts';
import {
  createSampleAiStudioZip,
  inspectProjectZip,
  loadAndUnwrapZip,
  patchViteConfigForElectron,
} from './server/projectAnalyzer.ts';
import {
  buildAfterPackScript,
  buildCompileScriptBat,
  buildCompileScriptSh,
  buildElectronBuilderFlags,
  buildLinuxDesktopEntry,
  buildLinuxInstallScript,
  buildTargetDockerfile,
  buildTargetElectronMain,
  buildTargetElectronPreload,
  buildTauriBundleTargets,
  buildTauriCompileScriptBat,
  buildTauriCompileScriptSh,
  buildTauriDockerfile,
  patchTauriConfig,
} from './server/targetTemplates.ts';
import {
  buildDeliverableProjectZip,
  getDeliverableFiles,
} from './server/deliverables.ts';
import {
  sanitizeDisplayName,
  toAppId,
  toAppSlug,
  toStartupWMClass,
} from './src/shared/sanitize.ts';
import {
  DEFAULT_SERVER_PORT,
  isValidUserPort,
  loadServerSettings,
  MAX_USER_PORT,
  MIN_USER_PORT,
  resolveSettingsPath,
  saveServerSettings,
} from './server/settings.ts';
import type {
  AppSettingsState,
  BuildConfig,
  BuildResultFile,
  BuildSessionResult,
  LinuxCategory,
  TargetId,
} from './src/shared/types.ts';

dotenv.config();

const savedServerSettings = loadServerSettings();
const ELECTRON_MANAGED = process.env.ELECTRON_MANAGED_PORT === '1';
const ENV_PORT_SET =
  Boolean(process.env.PORT && String(process.env.PORT).trim()) && !ELECTRON_MANAGED;
const PORT = Number(process.env.PORT || savedServerSettings.port || DEFAULT_SERVER_PORT);
const VALID_TARGETS = new Set<TargetId>([
  'linux-appimage',
  'win-portable',
  'mac-dmg',
]);
const VALID_CATEGORIES = new Set<LinuxCategory>([
  'Utility',
  'Development',
  'Productivity',
  'Graphics',
  'Network',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 100 * 1024 * 1024, // 100 MB max ZIP upload
    files: 2,
  },
});

const STAGED_UPLOADS_DIR = path.join(os.tmpdir(), 'googleaistudio-appmaker-uploads');
const MAX_STAGED_UPLOAD_BYTES = 100 * 1024 * 1024;
const stagedUploads = new Map<string, { filePath: string; totalBytes: number; createdAt: number }>();

const TRANSIENT_LOCK_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY']);

function isTransientLockError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return typeof code === 'string' && TRANSIENT_LOCK_CODES.has(code);
}

function safeRmSync(
  targetPath: string,
  options: { recursive?: boolean; force?: boolean; maxRetries?: number; retryDelay?: number } = {}
): void {
  try {
    fs.rmSync(targetPath, {
      maxRetries: 5,
      retryDelay: 250,
      ...options,
    });
  } catch {
    // Best-effort cleanup; ignore Windows Defender / indexer locks
  }
}

async function safeRmAsync(targetPath: string): Promise<void> {
  try {
    await fs.promises.rm(targetPath, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 400,
    });
  } catch {
    // Best-effort cleanup; never crash server on background temp removal
  }
}

async function waitForReadableFile(filePath: string, attempts = 8, delayMs = 300): Promise<fs.Stats> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const stat = await fs.promises.stat(filePath);
      const fh = await fs.promises.open(filePath, 'r');
      await fh.close();
      return stat;
    } catch (err) {
      lastErr = err;
      if (isTransientLockError(err) && i < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

async function copyFileWithRetry(srcPath: string, destPath: string, attempts = 8, delayMs = 300): Promise<void> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      await fs.promises.copyFile(srcPath, destPath);
      return;
    } catch (err) {
      lastErr = err;
      if (isTransientLockError(err) && i < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function pruneStagedUploads(): void {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [id, entry] of stagedUploads.entries()) {
    if (entry.createdAt < cutoff) {
      stagedUploads.delete(id);
      safeRmSync(entry.filePath, { force: true });
    }
  }
}

function sanitizeBuildConfig(raw: Record<string, unknown>): BuildConfig {
  const rawName = typeof raw.appName === 'string' ? raw.appName : 'My AI Studio App';
  const appName = sanitizeDisplayName(rawName) || 'My AI Studio App';
  const appSlug = toAppSlug(
    typeof raw.appSlug === 'string' && raw.appSlug.trim() ? raw.appSlug : appName
  );
  const startupWmClass = toStartupWMClass(appName);
  const appId = toAppId(appSlug);

  const rawTargets = Array.isArray(raw.targets) ? raw.targets : ['linux-appimage'];
  const targets = rawTargets.filter(
    (t): t is TargetId => typeof t === 'string' && VALID_TARGETS.has(t as TargetId)
  );
  if (targets.length === 0) targets.push('linux-appimage');

  const linuxCategory =
    typeof raw.linuxCategory === 'string' && VALID_CATEGORIES.has(raw.linuxCategory as LinuxCategory)
      ? (raw.linuxCategory as LinuxCategory)
      : 'Utility';

  const version =
    typeof raw.version === 'string' && /^\d+\.\d+\.\d+$/.test(raw.version.trim())
      ? raw.version.trim()
      : '1.0.0';

  return {
    appName,
    appSlug,
    startupWmClass,
    appId,
    version,
    targets,
    linuxCategory,
    includeDesktopHelper: Boolean(raw.includeDesktopHelper),
    patchViteBase: raw.patchViteBase !== false,
    runtime:
      raw.runtime === 'tauri' || raw.runtime === 'electron' ? raw.runtime : undefined,
  };
}

function writeNdjson(res: Response, payload: object): void {
  res.write(`${JSON.stringify(payload)}\n`);
}

async function createServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/environment', async (_req: Request, res: Response) => {
    try {
      const report = await probeEnvironment();
      res.json(report);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to inspect host environment.',
      });
    }
  });

  app.get('/api/settings', (_req: Request, res: Response) => {
    const saved = loadServerSettings();
    const state: AppSettingsState = {
      port: saved.port,
      activePort: PORT,
      defaultPort: DEFAULT_SERVER_PORT,
      portLockedByEnv: ENV_PORT_SET,
      electronManaged: ELECTRON_MANAGED,
      settingsPath: resolveSettingsPath(),
      updatedAt: saved.updatedAt,
      ...(saved.appearance ? { appearance: saved.appearance } : {}),
    };
    res.json(state);
  });

  app.put('/api/settings', (req: Request, res: Response) => {
    try {
      const hasPort = req.body?.port !== undefined;
      const hasAppearance = req.body?.appearance !== undefined;
      if (!hasPort && !hasAppearance) {
        res.status(400).json({ error: 'No settings fields were provided to save.' });
        return;
      }

      let nextPort: number | undefined;
      if (hasPort) {
        const rawPort = Number(req.body.port);
        if (!isValidUserPort(rawPort)) {
          res.status(400).json({
            error: `Port must be a whole number between ${MIN_USER_PORT} and ${MAX_USER_PORT}.`,
          });
          return;
        }
        nextPort = rawPort;
      }

      const saved = saveServerSettings({
        ...(nextPort !== undefined ? { port: nextPort } : {}),
        ...(hasAppearance ? { appearance: req.body.appearance } : {}),
      });
      const state: AppSettingsState = {
        port: saved.port,
        activePort: PORT,
        defaultPort: DEFAULT_SERVER_PORT,
        portLockedByEnv: ENV_PORT_SET,
        electronManaged: ELECTRON_MANAGED,
        settingsPath: resolveSettingsPath(),
        updatedAt: saved.updatedAt,
        ...(saved.appearance ? { appearance: saved.appearance } : {}),
      };
      res.json(state);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to save settings.',
      });
    }
  });

  app.post('/api/toolchain/bootstrap', async (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    await runStartupBootstrap((event) => {
      writeNdjson(res, event);
    });
    res.end();
  });

  app.get('/api/deliverables', (_req: Request, res: Response) => {
    res.json({ files: getDeliverableFiles() });
  });

  app.get('/api/deliverables/download', async (_req: Request, res: Response) => {
    try {
      const zipBuffer = await buildDeliverableProjectZip();
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="project-appmaker-desktop-source.zip"'
      );
      res.setHeader('Content-Length', String(zipBuffer.length));
      res.send(zipBuffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build desktop source archive.',
      });
    }
  });

  app.get('/api/sample-zip', async (_req: Request, res: Response) => {
    try {
      const { buffer, fileName } = await createSampleAiStudioZip();
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('X-Sample-Filename', fileName);
      res.send(buffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to create sample ZIP.',
      });
    }
  });

  app.get('/api/default-icon', (_req: Request, res: Response) => {
    try {
      const iconBuffer = createDefaultAppIconPng(512);
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(iconBuffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate default icon.',
      });
    }
  });

  app.post('/api/inspect-zip', upload.single('projectZip'), async (req: Request, res: Response) => {
    try {
      let zipBuffer: Buffer;
      let fileName: string;

      if (req.file) {
        zipBuffer = req.file.buffer;
        fileName = req.file.originalname || 'project.zip';
      } else if (req.body?.useSample === 'true') {
        const sample = await createSampleAiStudioZip();
        zipBuffer = sample.buffer;
        fileName = sample.fileName;
      } else {
        res.status(400).json({ error: 'Please upload a .zip project archive.' });
        return;
      }

      const inspection = await inspectProjectZip(zipBuffer, fileName);
      res.json(inspection);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to inspect uploaded ZIP archive.',
      });
    }
  });

  app.post('/api/validate-icon', upload.single('iconPng'), (req: Request, res: Response) => {
    if (!req.file) {
      res.status(400).json({ valid: false, error: 'Please choose a PNG, JPG, or JPEG image file.' });
      return;
    }
    const result = prepareIconToRecommendedPng(req.file.buffer, 512);
    if (!result.valid) {
      res.status(400).json(result);
      return;
    }
    const { normalizedPng: _normalizedPng, ...payload } = result;
    res.json(payload);
  });

  app.post(
    '/api/build-uploads/:uploadId/chunk',
    express.raw({ type: 'application/octet-stream', limit: '12mb' }),
    (req: Request, res: Response) => {
      try {
        pruneStagedUploads();
        const uploadId = String(req.params.uploadId || '');
        if (!/^[a-f0-9]{16,32}$/.test(uploadId)) {
          res.status(400).json({ error: 'Invalid upload session identifier.' });
          return;
        }
        const chunkIndex = Number(req.query.index);
        if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex > 1000) {
          res.status(400).json({ error: 'Invalid chunk index.' });
          return;
        }
        const chunkBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (chunkBuf.length === 0) {
          res.status(400).json({ error: 'Empty upload chunk.' });
          return;
        }

        fs.mkdirSync(STAGED_UPLOADS_DIR, { recursive: true });
        const filePath = path.join(STAGED_UPLOADS_DIR, `${uploadId}.zip`);
        let existing = stagedUploads.get(uploadId);
        if (chunkIndex === 0 || !existing) {
          fs.writeFileSync(filePath, chunkBuf);
          existing = { filePath, totalBytes: chunkBuf.length, createdAt: Date.now() };
          stagedUploads.set(uploadId, existing);
        } else {
          if (existing.totalBytes + chunkBuf.length > MAX_STAGED_UPLOAD_BYTES) {
            stagedUploads.delete(uploadId);
            safeRmSync(filePath, { force: true });
            res.status(413).json({ error: 'Uploaded archive exceeds the 100 MB limit.' });
            return;
          }
          fs.appendFileSync(filePath, chunkBuf);
          existing.totalBytes += chunkBuf.length;
        }

        res.json({ ok: true, receivedBytes: existing.totalBytes });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to store upload chunk.',
        });
      }
    }
  );

  app.post(
    '/api/build',
    upload.fields([
      { name: 'projectZip', maxCount: 1 },
      { name: 'iconPng', maxCount: 1 },
    ]),
    async (req: Request, res: Response) => {
      const startedAt = Date.now();
      const buildId = crypto.randomBytes(12).toString('hex');
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'googleaistudio-appmaker-'));

      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const log = (level: 'info' | 'command' | 'success' | 'warn' | 'error', message: string) => {
        writeNdjson(res, {
          type: 'log',
          entry: {
            id: crypto.randomBytes(6).toString('hex'),
            timestamp: new Date().toISOString().slice(11, 19),
            level,
            message,
          },
        });
      };

      const step = (id: string, state: 'active' | 'done' | 'error', detail?: string) => {
        writeNdjson(res, { type: 'step', id, state, detail });
      };

      try {
        const files = req.files as Record<string, Express.Multer.File[]> | undefined;
        const zipFile = files?.projectZip?.[0];
        const iconFile = files?.iconPng?.[0];

        let rawConfig: Record<string, unknown> = {};
        if (typeof req.body?.config === 'string') {
          rawConfig = JSON.parse(req.body.config) as Record<string, unknown>;
        }
        const config = sanitizeBuildConfig(rawConfig);

        let zipBuffer: Buffer;
        let sourceZipName: string;
        const uploadedZipId =
          typeof req.body?.uploadedZipId === 'string' ? req.body.uploadedZipId.trim() : '';
        if (zipFile) {
          zipBuffer = zipFile.buffer;
          sourceZipName = zipFile.originalname || 'project.zip';
        } else if (uploadedZipId && /^[a-f0-9]{16,32}$/.test(uploadedZipId)) {
          const staged = stagedUploads.get(uploadedZipId);
          if (!staged || !fs.existsSync(staged.filePath)) {
            throw new Error('Staged project ZIP upload expired or was not found. Please re-select the archive.');
          }
          zipBuffer = fs.readFileSync(staged.filePath);
          stagedUploads.delete(uploadedZipId);
          safeRmSync(staged.filePath, { force: true });
          sourceZipName =
            typeof req.body?.originalZipName === 'string' && req.body.originalZipName.trim()
              ? req.body.originalZipName.trim()
              : 'project.zip';
        } else if (req.body?.useSample === 'true') {
          const sample = await createSampleAiStudioZip();
          zipBuffer = sample.buffer;
          sourceZipName = sample.fileName;
        } else {
          throw new Error('No project .zip file was provided.');
        }

        // Step 1: Extract & unwrap ZIP
        step('extract', 'active', `Extracting ${sourceZipName}`);
        log('info', `Created isolated workspace: ${path.basename(workDir)}`);
        const { entries, unwrappedRootDir } = await loadAndUnwrapZip(zipBuffer);
        if (unwrappedRootDir) {
          log('info', `Unwrapped single nested root directory: ${unwrappedRootDir}/`);
        }

        const outZip = new JSZip();
        const generatedFiles: BuildResultFile[] = [];

        const recordFile = (
          filePath: string,
          data: Buffer | string,
          kind: BuildResultFile['kind'],
          options?: { executable?: boolean }
        ) => {
          const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
          outZip.file(
            filePath,
            buf,
            options?.executable ? { unixPermissions: '755' } : undefined
          );
          generatedFiles.push({
            path: filePath,
            sizeBytes: buf.length,
            executable: options?.executable,
            kind,
          });
        };

        let fileCount = 0;
        for (const item of entries) {
          const content = await item.entry.async('nodebuffer');
          outZip.file(item.safePath, content);
          fileCount++;
        }
        log('success', `Extracted ${fileCount} project file(s) with path-traversal protection enabled.`);
        step('extract', 'done', `${fileCount} files extracted`);

        // Step 2: Inspect project framework & Vite config
        step('inspect', 'active', 'Detecting framework and build scripts');
        const inspection = await inspectProjectZip(zipBuffer, sourceZipName);
        log('info', `Detected framework: ${inspection.frameworkLabel} (output: ${inspection.outputDir}/)`);

        if (config.patchViteBase && inspection.viteConfigFile) {
          const existingCfg = await outZip.file(inspection.viteConfigFile)?.async('string');
          if (existingCfg) {
            const { patched, changed } = patchViteConfigForElectron(existingCfg);
            if (changed) {
              outZip.file(inspection.viteConfigFile, patched);
              log('success', `Patched ${inspection.viteConfigFile} -> base: './' for Electron file:// paths.`);
              generatedFiles.push({
                path: inspection.viteConfigFile,
                sizeBytes: Buffer.byteLength(patched),
                kind: 'config',
              });
            } else {
              log('info', `${inspection.viteConfigFile} already resolves relative base paths.`);
            }
          }
        }
        step('inspect', 'done', inspection.frameworkLabel);

        const isTauriBuild =
          config.runtime === 'electron'
            ? false
            : config.runtime === 'tauri'
              ? true
              : inspection.runtime === 'tauri';
        const tauriMajor = inspection.tauriVersion === 'v1' ? 'v1' : 'v2';

        // Step 3: Inject desktop wrapper / configure Tauri metadata
        if (isTauriBuild) {
          step('inject', 'active', `Configuring Tauri ${tauriMajor} metadata & preserving Rust backend`);
          const tauriCliRange = tauriMajor === 'v1' ? '^1.6.0' : '^2.13.1';
          if (inspection.tauriConfigFile && inspection.tauriConfigFile.endsWith('.json')) {
            const rawConf = await outZip.file(inspection.tauriConfigFile)?.async('string');
            if (rawConf) {
              const { patched, changed } = patchTauriConfig(rawConf, config, tauriMajor);
              if (changed) {
                recordFile(inspection.tauriConfigFile, patched, 'config');
                log('success', `Updated ${inspection.tauriConfigFile} for Tauri ${tauriMajor} targets (${buildTauriBundleTargets(config.targets).join(', ')}).`);
              }
            }
          }

          const existingPkgRaw = await outZip.file('package.json')?.async('string');
          let pkg: Record<string, unknown>;
          try {
            pkg = existingPkgRaw
              ? (JSON.parse(existingPkgRaw) as Record<string, unknown>)
              : { name: config.appSlug, version: config.version, private: true, scripts: {} };
          } catch {
            pkg = { name: config.appSlug, version: config.version, private: true, scripts: {} };
          }
          const prevDevDeps = (pkg.devDependencies as Record<string, string>) || {};
          const prevDeps = (pkg.dependencies as Record<string, string>) || {};
          const prevScripts = (pkg.scripts as Record<string, string>) || {};
          if (!prevDevDeps['@tauri-apps/cli'] && !prevDeps['@tauri-apps/cli']) {
            pkg.devDependencies = {
              ...prevDevDeps,
              '@tauri-apps/cli': tauriCliRange,
            };
            log('info', `Added @tauri-apps/cli (${tauriCliRange}) to package.json devDependencies.`);
          }
          pkg.scripts = {
            ...prevScripts,
            'desktop:start': prevScripts['desktop:start'] || 'tauri dev',
            'desktop:build': `tauri build --bundles ${buildTauriBundleTargets(config.targets).join(',')}`,
          };
          recordFile('package.json', JSON.stringify(pkg, null, 2), 'config');
          log('info', 'Preserved native src-tauri/ Rust project (Electron wrapper not injected).');
          step('inject', 'done', `Tauri ${tauriMajor} configured`);

          // Step 4: Pure-JS cross-platform icon conversion (Tauri icons dir + build-resources)
          step('icons', 'active', 'Generating Tauri icons (32px, 128px, 128@2x, 512px, .ico, .icns)');
          let rawIconBuffer: Buffer;
          if (iconFile) {
            const prep = prepareIconToRecommendedPng(iconFile.buffer, 512);
            if (!prep.valid || !prep.normalizedPng) {
              throw new Error(prep.error || 'Invalid icon file.');
            }
            rawIconBuffer = prep.normalizedPng;
            if (prep.converted) {
              log(
                'info',
                `Converted custom icon (${prep.sourceFormat.toUpperCase()} ${prep.sourceWidth}×${prep.sourceHeight}px → ${prep.width}×${prep.height}px PNG).`
              );
            } else {
              log('info', `Validated custom icon (${prep.width}×${prep.height}px PNG).`);
            }
          } else {
            rawIconBuffer = createDefaultAppIconPng(512);
            log('info', 'No custom icon uploaded; generated crisp 512×512 PNG default icon.');
          }

          const iconBundle = generateIconBundle(rawIconBuffer);
          recordFile('src-tauri/icons/icon.ico', iconBundle.ico, 'icon');
          recordFile('src-tauri/icons/icon.icns', iconBundle.icns, 'icon');
          recordFile('src-tauri/icons/icon.png', iconBundle.sourcePng, 'icon');
          const p32 = iconBundle.linuxPngs.find((p) => p.size === 32);
          const p128 = iconBundle.linuxPngs.find((p) => p.size === 128);
          const p256 = iconBundle.linuxPngs.find((p) => p.size === 256);
          if (p32) recordFile('src-tauri/icons/32x32.png', p32.buffer, 'icon');
          if (p128) recordFile('src-tauri/icons/128x128.png', p128.buffer, 'icon');
          if (p256) recordFile('src-tauri/icons/128x128@2x.png', p256.buffer, 'icon');
          recordFile('build-resources/icon.ico', iconBundle.ico, 'icon');
          recordFile('build-resources/icon.icns', iconBundle.icns, 'icon');
          for (const lpng of iconBundle.linuxPngs) {
            recordFile(lpng.path, lpng.buffer, 'icon');
          }
          log('success', 'Generated Tauri src-tauri/icons/ bundle (.ico, .icns, 32/128/256/512 PNG).');
          step('icons', 'done', 'Tauri icon set ready');

          // Step 5: Assemble Tauri build scripts & run native build when Rust toolchain is available
          step('package', 'active', `Preparing Tauri ${tauriMajor} build scripts & checking Rust toolchain`);
          recordFile('build-desktop.sh', buildTauriCompileScriptSh(config, tauriMajor), 'script', { executable: true });
          recordFile('build-desktop.bat', buildTauriCompileScriptBat(config, tauriMajor), 'script');
          recordFile('Dockerfile.build', buildTauriDockerfile(config, tauriMajor), 'docker');
          const compileCommand = `npx tauri build --bundles ${buildTauriBundleTargets(config.targets).join(',')}`;

          const bundleBuffer = await outZip.generateAsync({
            type: 'nodebuffer',
            compression: 'DEFLATE',
            platform: 'UNIX',
          });
          const bundleFileName = `${config.appSlug}-tauri-bundle.zip`;
          const hostEnv = await probeEnvironment();
          const compileResult = await compileTauriNativeTargets({
            buildId,
            config,
            environment: hostEnv,
            outZip,
            workDir,
            tauriVersion: tauriMajor,
            onLog: (level, message) => log(level, message),
          });
          registerBuildOutput(buildId, bundleBuffer, bundleFileName, compileResult.storedFiles);

          const stepSummary =
            compileResult.artifacts.length > 0
              ? `${compileResult.artifacts.map((a) => a.fileName).join(', ')} ready`
              : 'Tauri source bundle ready (requires Rust/WebKit2GTK to compile)';
          step('package', compileResult.compileError && compileResult.artifacts.length === 0 ? 'error' : 'done', stepSummary);

          const result: BuildSessionResult = {
            buildId,
            appName: config.appName,
            appSlug: config.appSlug,
            targets: config.targets,
            artifacts: compileResult.artifacts,
            skippedTargets: compileResult.skippedTargets,
            compileError: compileResult.compileError,
            bundleFileName,
            bundleSizeBytes: bundleBuffer.length,
            bundleDownloadUrl: `/api/builds/${buildId}/download`,
            completedAt: new Date().toISOString(),
            durationMs: Date.now() - startedAt,
            generatedFiles: generatedFiles.sort((a, b) => a.path.localeCompare(b.path)),
            iconSizesGenerated: iconBundle.linuxPngs.map((i) => `${i.size}×${i.size}`),
            hasLinuxHelper: false,
            compileCommand,
            runtime: 'tauri',
            tauriVersion: tauriMajor,
          };

          writeNdjson(res, { type: 'complete', result });
          res.end();
          return;
        }

        // Step 3: Inject Electron wrapper and package.json target configs
        step('inject', 'active', 'Injecting Electron wrapper & target configs');
        const mainCode = buildTargetElectronMain(config, inspection.outputDir, inspection.serverEntryFile);
        const preloadCode = buildTargetElectronPreload();
        recordFile('electron-main.cjs', mainCode, 'electron');
        recordFile('electron-preload.cjs', preloadCode, 'electron');
        log(
          'info',
          inspection.serverEntryFile
            ? `Generated electron-main.cjs with embedded server launcher (${inspection.serverEntryFile} -> dist-server.cjs).`
            : 'Generated electron-main.cjs (1280×800, contextIsolation: true, nodeIntegration: false).'
        );
        log('info', 'Generated electron-preload.cjs with safe contextBridge metadata exposure.');

        const existingPkgRaw = await outZip.file('package.json')?.async('string');
        let pkg: Record<string, unknown>;
        try {
          pkg = existingPkgRaw
            ? (JSON.parse(existingPkgRaw) as Record<string, unknown>)
            : { name: config.appSlug, version: config.version, private: true, scripts: {} };
        } catch {
          pkg = { name: config.appSlug, version: config.version, private: true, scripts: {} };
        }

        const winTargets: string[] = [];
        if (config.targets.includes('win-portable')) winTargets.push('portable');

        recordFile('after-pack.cjs', buildAfterPackScript(), 'electron');

        const buildSection: Record<string, unknown> = {
          appId: config.appId,
          productName: config.appName,
          executableName: config.appSlug,
          afterPack: './after-pack.cjs',
          directories: {
            output: 'release',
            buildResources: 'build-resources',
          },
          files: [
            inspection.outputDir === '.' ? '**/*' : `${inspection.outputDir}/**/*`,
            ...(inspection.serverEntryFile ? ['dist-server.cjs'] : []),
            'electron-main.cjs',
            'electron-preload.cjs',
            'build-resources/**/*',
            'package.json',
            ...(inspection.outputDir === '.'
              ? ['!after-pack.cjs', '!build-desktop.sh', '!build-desktop.bat', '!Dockerfile.build', '!release/**/*']
              : []),
          ],
        };

        if (config.targets.includes('linux-appimage')) {
          buildSection.linux = {
            target: ['AppImage'],
            category: config.linuxCategory,
            icon: 'build-resources/icons',
            artifactName: `${config.appSlug}.\${ext}`,
          };
        }

        if (winTargets.length > 0) {
          buildSection.win = {
            target: winTargets,
            icon: 'build-resources/icon.ico',
            requestedExecutionLevel: 'asInvoker',
            verifyUpdateCodeSignature: false,
          };
          if (winTargets.includes('portable')) {
            buildSection.portable = {
              artifactName: `${config.appSlug}-portable.\${ext}`,
            };
          }
        }

        if (config.targets.includes('mac-dmg')) {
          buildSection.mac = {
            target: ['dmg'],
            icon: 'build-resources/icon.icns',
            category: 'public.app-category.utilities',
            hardenedRuntime: false,
            gatekeeperAssess: false,
            artifactName: `${config.appSlug}.\${ext}`,
          };
        }
        log('info', 'Added after-pack.cjs for macOS ad-hoc signing, Linux ELF permissions, and Windows Mark-of-the-Web cleanup.');

        const prevDevDeps = (pkg.devDependencies as Record<string, string>) || {};
        const prevScripts = (pkg.scripts as Record<string, string>) || {};
        const builderFlags = buildElectronBuilderFlags(config.targets);

        if (typeof pkg.description !== 'string' || !pkg.description.trim()) {
          pkg.description = `${config.appName} desktop application packaged with ProjectAppmaker.`;
        }
        if (!pkg.author) {
          pkg.author = config.appName;
        }
        pkg.main = 'electron-main.cjs';
        pkg.scripts = {
          ...prevScripts,
          ...(inspection.serverEntryFile
            ? {
                'desktop:server': `esbuild ${inspection.serverEntryFile} --bundle --platform=node --format=cjs --packages=external --outfile=dist-server.cjs`,
              }
            : {}),
          'desktop:start': 'electron .',
          'desktop:build': `electron-builder ${builderFlags.join(' ')}`,
        };
        pkg.devDependencies = {
          ...prevDevDeps,
          electron: '^45.8.2',
          'electron-builder': '^26.18.0',
        };
        pkg.build = buildSection;

        recordFile('package.json', JSON.stringify(pkg, null, 2), 'config');
        log('success', `Configured package.json targets: ${config.targets.join(', ')}`);
        step('inject', 'done', 'Wrapper & configs injected');

        // Step 4: Pure-JS cross-platform icon conversion
        step('icons', 'active', 'Converting icon to 512×512 PNG, .ico, .icns & Linux icon set');
        let rawIconBuffer: Buffer;
        if (iconFile) {
          const prep = prepareIconToRecommendedPng(iconFile.buffer, 512);
          if (!prep.valid || !prep.normalizedPng) {
            throw new Error(prep.error || 'Invalid icon file.');
          }
          rawIconBuffer = prep.normalizedPng;
          if (prep.converted) {
            log(
              'info',
              `Converted custom icon (${prep.sourceFormat.toUpperCase()} ${prep.sourceWidth}×${prep.sourceHeight}px → ${prep.width}×${prep.height}px PNG).`
            );
          } else {
            log('info', `Validated custom icon (${prep.width}×${prep.height}px PNG).`);
          }
        } else {
          rawIconBuffer = createDefaultAppIconPng(512);
          log('info', 'No custom icon uploaded; generated crisp 512×512 PNG default icon.');
        }

        const iconBundle = generateIconBundle(rawIconBuffer);
        recordFile('build-resources/icon.ico', iconBundle.ico, 'icon');
        recordFile('build-resources/icon.icns', iconBundle.icns, 'icon');
        for (const lpng of iconBundle.linuxPngs) {
          recordFile(lpng.path, lpng.buffer, 'icon');
        }
        log(
          'success',
          `Generated icon.ico, icon.icns, and ${iconBundle.linuxPngs.length} freedesktop PNG sizes (16×16 to 512×512).`
        );
        step('icons', 'done', 'ICO, ICNS & 7 PNG sizes ready');

        // Step 5: Assemble scripts, compile compatible targets natively, & store outputs
        step('package', 'active', 'Preparing build scripts & compiling target executables');
        const hasLinuxTarget = config.targets.includes('linux-appimage');
        const hasLinuxHelper = hasLinuxTarget && config.includeDesktopHelper;
        if (hasLinuxHelper) {
          const desktopEntry = buildLinuxDesktopEntry(config);
          const installScript = buildLinuxInstallScript(config);
          recordFile(`${config.appSlug}.desktop`, desktopEntry, 'helper');
          recordFile(`install-${config.appSlug}.sh`, installScript, 'helper', { executable: true });
          log('info', `Added Linux helper install-${config.appSlug}.sh (chmod 0755, includes --uninstall) & ${config.appSlug}.desktop.`);
        }

        const hasWebBuildScript = Boolean(prevScripts.build);
        recordFile(
          'build-desktop.sh',
          buildCompileScriptSh(config, hasWebBuildScript, inspection.serverEntryFile),
          'script',
          { executable: true }
        );
        recordFile(
          'build-desktop.bat',
          buildCompileScriptBat(config, hasWebBuildScript, inspection.serverEntryFile),
          'script'
        );
        recordFile('Dockerfile.build', buildTargetDockerfile(config, inspection.serverEntryFile), 'docker');

        const compileCommand = `APPIMAGE_EXTRACT_AND_RUN=1 npx electron-builder ${builderFlags.join(' ')}`;

        const bundleBuffer = await outZip.generateAsync({
          type: 'nodebuffer',
          compression: 'DEFLATE',
          platform: 'UNIX',
        });
        const bundleFileName = `${config.appSlug}-desktop-bundle.zip`;

        const hostEnv = await probeEnvironment();
        const compileResult = await compileNativeTargets({
          buildId,
          config,
          environment: hostEnv,
          outZip,
          workDir,
          hasWebBuildScript,
          serverEntryFile: inspection.serverEntryFile,
          onLog: (level, message) => log(level, message),
        });

        registerBuildOutput(buildId, bundleBuffer, bundleFileName, compileResult.storedFiles);

        const stepSummary =
          compileResult.artifacts.length > 0
            ? `${compileResult.artifacts.map((a) => a.fileName).join(', ')} ready`
            : compileResult.skippedTargets.length > 0
              ? 'Requires native host OS to compile target'
              : 'Source bundle prepared';

        step('package', compileResult.compileError && compileResult.artifacts.length === 0 ? 'error' : 'done', stepSummary);

        const result: BuildSessionResult = {
          buildId,
          appName: config.appName,
          appSlug: config.appSlug,
          targets: config.targets,
          artifacts: compileResult.artifacts,
          skippedTargets: compileResult.skippedTargets,
          compileError: compileResult.compileError,
          bundleFileName,
          bundleSizeBytes: bundleBuffer.length,
          bundleDownloadUrl: `/api/builds/${buildId}/download`,
          completedAt: new Date().toISOString(),
          durationMs: Date.now() - startedAt,
          generatedFiles: generatedFiles.sort((a, b) => a.path.localeCompare(b.path)),
          iconSizesGenerated: iconBundle.linuxPngs.map((i) => `${i.size}×${i.size}`),
          hasLinuxHelper,
          compileCommand,
          runtime: 'electron',
        };

        writeNdjson(res, { type: 'complete', result });
        res.end();
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Build pipeline failed.';
        log('error', message);
        writeNdjson(res, { type: 'error', message });
        res.end();
      } finally {
        void safeRmAsync(workDir);
      }
    }
  );

  app.get('/api/builds/:buildId/artifacts/:artifactId', async (req: Request, res: Response) => {
    const buildId = String(req.params.buildId || '');
    const artifactId = String(req.params.artifactId || '');
    const artifact = getStoredArtifact(buildId, artifactId);
    if (!artifact || !fs.existsSync(artifact.filePath)) {
      res.status(404).json({ error: 'Compiled executable expired or not found. Run the build again.' });
      return;
    }

    try {
      await waitForReadableFile(artifact.filePath);
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      const reason =
        code === 'ENOENT'
          ? 'Compiled file was removed or quarantined by antivirus.'
          : err instanceof Error
            ? err.message
            : 'file locked';
      res.status(code === 'ENOENT' ? 404 : 503).json({
        error: `Could not read compiled file (${reason}). Try Save Local or rebuild.`,
      });
      return;
    }

    const safeName = artifact.fileName.replace(/["\r\n]/g, '_');
    res.download(
      artifact.filePath,
      safeName,
      {
        dotfiles: 'allow',
        cacheControl: false,
        etag: false,
        lastModified: false,
        headers: {
          'Content-Type': artifact.contentType,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      },
      (err) => {
        if (!err) return;
        const code = (err as { code?: string } | null)?.code;
        if (code === 'ECONNABORTED' || code === 'ECONNRESET' || code === 'ECANCELED') {
          return;
        }
        if (!res.headersSent) {
          res.status(code === 'ENOENT' ? 404 : 500).json({
            error: `Could not read compiled file: ${err instanceof Error ? err.message : 'file unavailable'}.`,
          });
        }
      }
    );
  });

  app.post('/api/builds/:buildId/artifacts/:artifactId/save-local', async (req: Request, res: Response) => {
    const remoteIp = (req.ip || '').trim();
    const socketIp = (req.socket?.remoteAddress || '').trim();
    const loopbackSet = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
    const isLoopback = loopbackSet.has(remoteIp) || loopbackSet.has(socketIp);
    if (!isLoopback) {
      res.status(403).json({ error: 'Local Downloads save is restricted to localhost sessions.' });
      return;
    }

    const buildId = String(req.params.buildId || '');
    const artifactId = String(req.params.artifactId || '');
    const artifact = getStoredArtifact(buildId, artifactId);
    if (!artifact || !fs.existsSync(artifact.filePath)) {
      res.status(404).json({ error: 'Compiled executable expired or not found. Run the build again.' });
      return;
    }

    const downloadsDir =
      process.platform === 'linux' && process.env.XDG_DOWNLOAD_DIR
        ? process.env.XDG_DOWNLOAD_DIR
        : path.join(os.homedir(), 'Downloads');
    try {
      await waitForReadableFile(artifact.filePath);
      await fs.promises.mkdir(downloadsDir, { recursive: true });
      const parsed = path.parse(path.basename(artifact.fileName));
      let destPath = path.join(downloadsDir, `${parsed.name}${parsed.ext}`);
      let counter = 1;
      while (fs.existsSync(destPath)) {
        destPath = path.join(downloadsDir, `${parsed.name}-${counter}${parsed.ext}`);
        counter++;
      }

      await copyFileWithRetry(artifact.filePath, destPath);

      if (process.platform === 'darwin') {
        execFile('xattr', ['-cr', destPath], { timeout: 4000 }, () => {
          execFile('open', ['-R', destPath], { timeout: 4000 }, () => undefined);
        });
      } else if (process.platform === 'linux') {
        if (parsed.ext.toLowerCase() === '.appimage') {
          await fs.promises.chmod(destPath, 0o755);
        }
        execFile('setfattr', ['-x', 'user.xdg.origin.url', destPath], { timeout: 3000 }, () => {
          execFile('xdg-open', [downloadsDir], { timeout: 4000 }, () => undefined);
        });
      } else if (process.platform === 'win32') {
        try {
          await fs.promises.unlink(`${destPath}:Zone.Identifier`);
        } catch {
          // Ignore if no Mark-of-the-Web stream exists
        }
        try {
          const { spawn } = await import('child_process');
          const child = spawn('explorer.exe', [`/select,${destPath}`], {
            detached: true,
            stdio: 'ignore',
          });
          child.on('error', () => undefined);
          child.unref();
        } catch {
          // Ignore Explorer reveal failures; file is already saved
        }
      }

      res.json({
        savedPath: destPath,
        fileName: path.basename(destPath),
      });
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      const hint =
        process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY' || code === 'ENOENT')
          ? ' Windows Defender or antivirus may have locked or quarantined the unsigned .exe.'
          : '';
      res.status(500).json({
        error:
          err instanceof Error
            ? `Failed to save to Downloads: ${err.message}${hint}`
            : `Failed to copy installer to Downloads.${hint}`,
      });
    }
  });

  app.get('/api/builds/:buildId/download', async (req: Request, res: Response) => {
    const buildId = String(req.params.buildId || '');
    const stored = getStoredBuild(buildId);
    if (!stored || !fs.existsSync(stored.bundlePath)) {
      res.status(404).json({ error: 'Build bundle expired or not found. Run the build again.' });
      return;
    }

    try {
      await waitForReadableFile(stored.bundlePath);
    } catch (err) {
      res.status(503).json({
        error: `Could not read source bundle: ${err instanceof Error ? err.message : 'file unavailable'}.`,
      });
      return;
    }

    const safeName = stored.bundleFileName.replace(/["\r\n]/g, '_');
    res.download(
      stored.bundlePath,
      safeName,
      {
        dotfiles: 'allow',
        cacheControl: false,
        etag: false,
        lastModified: false,
        headers: {
          'Content-Type': 'application/zip',
          'Cache-Control': 'no-store',
        },
      },
      (err) => {
        if (!err) return;
        const code = (err as { code?: string } | null)?.code;
        if (code === 'ECONNABORTED' || code === 'ECONNRESET' || code === 'ECANCELED') {
          return;
        }
        if (!res.headersSent) {
          res.status(500).json({
            error: `Could not read source bundle: ${err instanceof Error ? err.message : 'file unavailable'}.`,
          });
        }
      }
    );
  });

  app.use((err: unknown, _req: Request, res: Response, next: express.NextFunction) => {
    if (!err) {
      next();
      return;
    }
    const maybeMulter = err as { code?: string; message?: string; status?: number };
    const status =
      maybeMulter.code === 'LIMIT_FILE_SIZE'
        ? 413
        : typeof maybeMulter.status === 'number'
          ? maybeMulter.status
          : 400;
    const message =
      maybeMulter.code === 'LIMIT_FILE_SIZE'
        ? 'Uploaded archive exceeds the 100 MB limit.'
        : err instanceof Error
          ? err.message
          : 'Upload request failed.';
    res.status(status).json({ error: message });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const candidateDistDirs = [
      process.env.APP_ROOT ? path.resolve(process.env.APP_ROOT, 'dist') : '',
      typeof __dirname !== 'undefined' ? path.resolve(__dirname, 'dist') : '',
      path.resolve(process.cwd(), 'dist'),
    ].filter(Boolean);
    const distPath =
      candidateDistDirs.find((dir) => fs.existsSync(path.join(dir, 'index.html'))) ||
      path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const HOST = process.env.HOST || '0.0.0.0';
  const httpServer = app.listen(PORT, HOST, () => {
    console.log(`ProjectAppmaker running on http://localhost:${PORT}`);
  });
  httpServer.requestTimeout = 0;
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled async rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught server exception:', err);
});

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
