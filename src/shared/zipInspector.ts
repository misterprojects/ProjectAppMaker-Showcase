import JSZip from 'jszip';
import type {
  DesktopRuntime,
  ProjectFramework,
  ProjectInspection,
  TauriMajorVersion,
} from './types.ts';
import { sanitizeDisplayName, toAppSlug, toStartupWMClass } from './sanitize.ts';

export const MAX_ZIP_ENTRIES = 8000;
export const MAX_TOTAL_UNCOMPRESSED_BYTES = 250 * 1024 * 1024; // 250 MB

const BLOAT_DIRS = new Set([
  'node_modules',
  '.git',
  'release',
  'dist-electron',
  '.turbo',
  '.cache',
]);

export function findBloatDirectorySegment(safePath: string): string | null {
  const segments = safePath.split('/');
  for (let i = 0; i < segments.length - 1; i++) {
    if (BLOAT_DIRS.has(segments[i])) {
      return segments[i];
    }
    if (segments[i] === 'target' && i > 0 && segments[i - 1] === 'src-tauri') {
      return 'src-tauri/target';
    }
  }
  return null;
}

function normalizePosixSegments(unixPath: string): string | null {
  const parts = unixPath.split('/');
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length === 0) return null;
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.length > 0 ? stack.join('/') : null;
}

export function normalizeSafeZipPath(rawName: string): string | null {
  if (!rawName || rawName.includes('\0')) return null;
  const unixPath = rawName.replace(/\\/g, '/').trim();
  if (!unixPath || unixPath.startsWith('/') || /^[a-zA-Z]:/.test(unixPath)) {
    return null;
  }
  const normalized = normalizePosixSegments(unixPath);
  if (!normalized) return null;
  if (
    normalized === '__MACOSX' ||
    normalized.startsWith('__MACOSX/') ||
    normalized.endsWith('/.DS_Store') ||
    normalized === '.DS_Store'
  ) {
    return null;
  }
  return normalized;
}

export async function loadAndUnwrapZipData(zipBytes: ArrayBuffer | Uint8Array): Promise<{
  zip: JSZip;
  entries: { safePath: string; entry: JSZip.JSZipObject }[];
  unwrappedRootDir: string | null;
  totalUncompressedBytes: number;
  skippedBloatDirs: string[];
}> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(zipBytes);
  } catch {
    throw new Error('The selected file is not a valid .zip archive.');
  }

  const rawEntries: { safePath: string; entry: JSZip.JSZipObject }[] = [];
  const skippedBloatSet = new Set<string>();

  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const safePath = normalizeSafeZipPath(name);
    if (!safePath) continue;
    const bloatSeg = findBloatDirectorySegment(safePath);
    if (bloatSeg) {
      skippedBloatSet.add(bloatSeg);
      continue;
    }
    rawEntries.push({ safePath, entry });
    if (rawEntries.length > MAX_ZIP_ENTRIES) {
      throw new Error(`Archive contains too many source files (limit: ${MAX_ZIP_ENTRIES}).`);
    }
  }

  if (rawEntries.length === 0) {
    throw new Error('The uploaded ZIP archive does not contain any valid source files.');
  }

  const firstSegments = new Set<string>();
  let hasRootLevelFile = false;
  for (const item of rawEntries) {
    const slashIdx = item.safePath.indexOf('/');
    if (slashIdx === -1) {
      hasRootLevelFile = true;
      break;
    }
    firstSegments.add(item.safePath.slice(0, slashIdx));
  }

  let unwrappedRootDir: string | null = null;
  let entries = rawEntries;
  if (!hasRootLevelFile && firstSegments.size === 1) {
    const [singleRoot] = Array.from(firstSegments);
    unwrappedRootDir = singleRoot;
    const prefix = `${singleRoot}/`;
    entries = rawEntries
      .map((item) => ({
        safePath: item.safePath.startsWith(prefix) ? item.safePath.slice(prefix.length) : item.safePath,
        entry: item.entry,
      }))
      .filter((item) => item.safePath.length > 0);
  }

  let totalUncompressedBytes = 0;
  for (const item of entries) {
    const meta = (item.entry as unknown as { _data?: { uncompressedSize?: number } })._data;
    totalUncompressedBytes += meta?.uncompressedSize || 0;
    if (totalUncompressedBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error('Archive exceeds the 250 MB uncompressed safety limit.');
    }
  }

  return {
    zip,
    entries,
    unwrappedRootDir,
    totalUncompressedBytes,
    skippedBloatDirs: Array.from(skippedBloatSet).sort(),
  };
}

export async function inspectZipBytes(
  zipBytes: ArrayBuffer | Uint8Array,
  originalFileName: string,
  fileSizeBytes?: number
): Promise<{
  inspection: ProjectInspection;
  skippedBloatDirs: string[];
}> {
  const { entries, unwrappedRootDir, totalUncompressedBytes, skippedBloatDirs } =
    await loadAndUnwrapZipData(zipBytes);

  const fileMap = new Map<string, JSZip.JSZipObject>();
  for (const item of entries) {
    fileMap.set(item.safePath, item.entry);
  }

  const hasPackageJson = fileMap.has('package.json');
  const hasIndexHtml = fileMap.has('index.html') || fileMap.has('public/index.html');

  let pkg: Record<string, unknown> = {};
  if (hasPackageJson) {
    try {
      const raw = await fileMap.get('package.json')!.async('string');
      pkg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      pkg = {};
    }
  }

  const deps = {
    ...((pkg.dependencies as Record<string, string>) || {}),
    ...((pkg.devDependencies as Record<string, string>) || {}),
  };
  const scripts = (pkg.scripts as Record<string, string>) || {};

  // Detect Tauri project structure (v1 or v2)
  const tauriConfigCandidates = [
    'src-tauri/tauri.conf.json',
    'src-tauri/tauri.conf.json5',
    'tauri.conf.json',
  ];
  const tauriCargoCandidates = ['src-tauri/Cargo.toml', 'Cargo.toml'];
  const tauriConfigFile = tauriConfigCandidates.find((c) => fileMap.has(c)) || null;
  const tauriCargoToml = fileMap.has('src-tauri/Cargo.toml')
    ? 'src-tauri/Cargo.toml'
    : tauriConfigFile && fileMap.has('Cargo.toml')
      ? 'Cargo.toml'
      : null;

  const hasTauriDeps = Boolean(
    deps['@tauri-apps/api'] || deps['@tauri-apps/cli'] || deps['tauri-cli']
  );
  const hasElectronMarkers = Boolean(
    fileMap.has('electron-main.cjs') ||
      fileMap.has('electron-main.js') ||
      fileMap.has('electron/main.ts') ||
      deps.electron ||
      deps['electron-builder']
  );
  const isTauriProject = Boolean(
    fileMap.has('src-tauri/tauri.conf.json') ||
      fileMap.has('src-tauri/tauri.conf.json5') ||
      (tauriCargoToml && hasTauriDeps) ||
      (tauriConfigFile && !hasElectronMarkers)
  );

  let tauriVersion: TauriMajorVersion | null = null;
  let tauriProductName = '';
  let tauriPackageVersion = '';
  let tauriFrontendDist = '';
  let tauriConfRaw: Record<string, unknown> | null = null;

  if (tauriConfigFile && tauriConfigFile.endsWith('.json')) {
    try {
      const raw = await fileMap.get(tauriConfigFile)!.async('string');
      tauriConfRaw = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      tauriConfRaw = null;
    }
  }

  let cargoRaw = '';
  if (tauriCargoToml) {
    try {
      cargoRaw = await fileMap.get(tauriCargoToml)!.async('string');
    } catch {
      cargoRaw = '';
    }
  }

  if (isTauriProject) {
    const depVer = String(deps['@tauri-apps/cli'] || deps['@tauri-apps/api'] || '');
    const cargoIsV2 = /tauri\s*=\s*(?:"2|\{[^}]*version\s*=\s*"2)/.test(cargoRaw);
    const cargoIsV1 = /tauri\s*=\s*(?:"1|\{[^}]*version\s*=\s*"1)/.test(cargoRaw);
    const confIsV2 = Boolean(
      tauriConfRaw &&
        (typeof tauriConfRaw.productName === 'string' ||
          typeof tauriConfRaw.identifier === 'string' ||
          (tauriConfRaw.build &&
            typeof tauriConfRaw.build === 'object' &&
            'frontendDist' in (tauriConfRaw.build as Record<string, unknown>)) ||
          typeof tauriConfRaw.$schema === 'string' && String(tauriConfRaw.$schema).includes('/2'))
    );
    const depIsV1 = /^\D*1\./.test(depVer);
    if (confIsV2 || cargoIsV2 || (!depIsV1 && !cargoIsV1)) {
      tauriVersion = 'v2';
    } else {
      tauriVersion = 'v1';
    }

    if (tauriConfRaw) {
      const tauriPkg =
        tauriConfRaw.package && typeof tauriConfRaw.package === 'object'
          ? (tauriConfRaw.package as Record<string, unknown>)
          : null;
      const tauriBuild =
        tauriConfRaw.build && typeof tauriConfRaw.build === 'object'
          ? (tauriConfRaw.build as Record<string, unknown>)
          : null;

      tauriProductName =
        (typeof tauriConfRaw.productName === 'string' && tauriConfRaw.productName) ||
        (tauriPkg && typeof tauriPkg.productName === 'string' && tauriPkg.productName) ||
        '';
      tauriPackageVersion =
        (typeof tauriConfRaw.version === 'string' && tauriConfRaw.version) ||
        (tauriPkg && typeof tauriPkg.version === 'string' && tauriPkg.version) ||
        '';
      tauriFrontendDist =
        (tauriBuild && typeof tauriBuild.frontendDist === 'string' && tauriBuild.frontendDist) ||
        (tauriBuild && typeof tauriBuild.distDir === 'string' && tauriBuild.distDir) ||
        '';
    }
  }

  let framework: ProjectFramework = 'unknown';
  let frameworkLabel = 'Static HTML / Unknown';
  let outputDir = 'dist';
  let runtime: DesktopRuntime = 'electron';

  if (isTauriProject) {
    framework = 'tauri';
    runtime = 'tauri';
    frameworkLabel = `Tauri ${tauriVersion === 'v1' ? 'v1' : 'v2'} (Rust Desktop)`;
    outputDir = tauriFrontendDist
      ? tauriFrontendDist.replace(/^\.\.\//, '').replace(/^\.\//, '').replace(/\/+$/, '') || 'dist'
      : 'dist';
  } else if (
    deps.vite ||
    fileMap.has('vite.config.ts') ||
    fileMap.has('vite.config.js') ||
    fileMap.has('vite.config.mjs')
  ) {
    framework = 'vite';
    frameworkLabel = 'Vite (React / TypeScript)';
    outputDir = 'dist';
  } else if (deps['react-scripts']) {
    framework = 'cra';
    frameworkLabel = 'Create React App';
    outputDir = 'build';
  } else if (hasIndexHtml) {
    framework = 'static';
    frameworkLabel = 'Static HTML / JavaScript';
    outputDir = '.';
  }

  const viteConfigCandidates = ['vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'vite.config.cjs'];
  const viteConfigFile = viteConfigCandidates.find((c) => fileMap.has(c)) || null;
  let viteHasRelativeBase = false;
  if (viteConfigFile) {
    const content = await fileMap.get(viteConfigFile)!.async('string');
    viteHasRelativeBase = /base\s*:\s*['"]\.\/['"]/.test(content);
  }

  const serverCandidates = [
    'server.ts',
    'server.js',
    'server.mjs',
    'server.cjs',
    'src/server.ts',
    'src/server.js',
  ];
  const scriptBlob = `${scripts.dev || ''} ${scripts.start || ''}`;
  const hasBackendSignal = Boolean(
    !isTauriProject &&
      (deps.express ||
        deps.fastify ||
        deps.hono ||
        deps.koa ||
        /\bserver\.(ts|js|mjs|cjs)\b/.test(scriptBlob))
  );
  const serverEntryFile = hasBackendSignal
    ? serverCandidates.find((c) => fileMap.has(c)) || null
    : null;

  const zipBaseName = originalFileName.replace(/\.zip$/i, '').replace(/[-_]+/g, ' ');
  const pkgName =
    typeof pkg.name === 'string' && pkg.name !== 'react-example' && pkg.name !== 'app'
      ? pkg.name.replace(/[-_]+/g, ' ')
      : '';
  const detectedName =
    sanitizeDisplayName(tauriProductName || pkgName || zipBaseName) || 'My AI Studio App';
  const sanitizedSlug = toAppSlug(detectedName);
  const startupWmClass = toStartupWMClass(detectedName);

  const warnings: string[] = [];
  if (skippedBloatDirs.length > 0) {
    warnings.push(
      `Excluded regenerable folders (${skippedBloatDirs.join(', ')}) so only project source files are packaged.`
    );
  }
  if (isTauriProject) {
    warnings.push(
      `Detected native Tauri ${tauriVersion || 'v2'} project${tauriConfigFile ? ` (${tauriConfigFile})` : ''}: preserves src-tauri/ Rust code and packages via Tauri CLI instead of injecting Electron.`
    );
    if (!tauriCargoToml) {
      warnings.push('No src-tauri/Cargo.toml found — confirm your Rust crate directory is included before compiling.');
    }
    if (tauriConfRaw) {
      const v2Bundle =
        tauriConfRaw.bundle && typeof tauriConfRaw.bundle === 'object'
          ? (tauriConfRaw.bundle as Record<string, unknown>)
          : null;
      const v1Tauri =
        tauriConfRaw.tauri && typeof tauriConfRaw.tauri === 'object'
          ? (tauriConfRaw.tauri as Record<string, unknown>)
          : null;
      const v1Bundle =
        v1Tauri?.bundle && typeof v1Tauri.bundle === 'object'
          ? (v1Tauri.bundle as Record<string, unknown>)
          : null;
      const rawExternal = (v2Bundle || v1Bundle)?.externalBin;
      const externalBins = Array.isArray(rawExternal)
        ? rawExternal.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        : [];
      const confDirPrefix =
        tauriConfigFile && tauriConfigFile.includes('/')
          ? `${tauriConfigFile.slice(0, tauriConfigFile.lastIndexOf('/'))}/`
          : '';
      const allPaths = Array.from(fileMap.keys());
      const missingExternal = externalBins.filter((entry) => {
        const expectedPrefix = `${confDirPrefix}${entry}`;
        return !allPaths.some(
          (p) => p === expectedPrefix || p.startsWith(`${expectedPrefix}-`) || p.startsWith(`${expectedPrefix}.`)
        );
      });
      if (missingExternal.length > 0) {
        const hasSidecarScript = Object.keys(scripts).some((name) =>
          /^(?:build|compile|bundle|make|prepare|package|fetch|download|setup|copy)[:_-]?(?:sidecar|backend|server|bin|binary|binaries|sidecars|tauri[-_]?bin|ffmpeg|git[-_]?lfs)$/i.test(
            name
          )
        );
        warnings.push(
          hasSidecarScript
            ? `Tauri sidecar binary not prebuilt in archive (${missingExternal.join(', ')}); Appmaker will run your sidecar build script and copy available host/Homebrew CLI tools before compiling.`
            : `Tauri declares externalBin sidecar(s) missing from this archive (${missingExternal.join(', ')}). Known CLI tools (like ffmpeg, git-lfs) are copied from host/Homebrew automatically; custom sidecars require the prebuilt binary or a build script.`
        );
      }
    }
  } else {
    if (!hasIndexHtml) {
      warnings.push('No root index.html was detected; confirm the project builds an index.html file.');
    }
    if (framework === 'vite' && viteConfigFile && !viteHasRelativeBase) {
      warnings.push(
        `${viteConfigFile} will be patched to set base: './' so assets load reliably over file:// in Electron.`
      );
    }
    if (serverEntryFile) {
      warnings.push(
        `Full-stack backend detected (${serverEntryFile}): will be compiled into dist-server.cjs and launched automatically inside Electron.`
      );
    }
  }

  const keyFiles = entries
    .map((e) => e.safePath)
    .filter((p) => !p.includes('node_modules/') && !p.includes('src-tauri/target/'))
    .sort((a, b) => a.localeCompare(b))
    .slice(0, 18);

  const rawByteLen =
    typeof fileSizeBytes === 'number'
      ? fileSizeBytes
      : zipBytes instanceof ArrayBuffer
        ? zipBytes.byteLength
        : zipBytes.byteLength;

  return {
    inspection: {
      fileName: originalFileName,
      fileSizeBytes: rawByteLen,
      unwrappedRootDir,
      totalFiles: entries.length,
      totalUncompressedBytes,
      framework,
      frameworkLabel,
      outputDir,
      detectedName,
      sanitizedSlug,
      startupWmClass,
      packageVersion:
        tauriPackageVersion || (typeof pkg.version === 'string' ? pkg.version : '1.0.0'),
      hasPackageJson,
      hasIndexHtml,
      viteConfigFile,
      viteHasRelativeBase,
      serverEntryFile,
      runtime,
      tauriVersion,
      tauriConfigFile,
      tauriCargoToml,
      keyFiles,
      scripts,
      warnings,
    },
    skippedBloatDirs,
  };
}

export async function repackCleanZipBlob(zipBytes: ArrayBuffer | Uint8Array): Promise<Blob> {
  const { entries } = await loadAndUnwrapZipData(zipBytes);
  const cleanZip = new JSZip();
  for (const item of entries) {
    const content = await item.entry.async('uint8array');
    cleanZip.file(item.safePath, content);
  }
  return cleanZip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}
