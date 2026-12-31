import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  Check,
  CheckCircle2,
  FileArchive,
  Image as ImageIcon,
  Info,
  Loader2,
  Moon,
  Package,
  Sun,
  Upload,
  X,
} from 'lucide-react';
import { AppLogo } from './components/AppLogo';
import { StartupSplash } from './components/StartupSplash';
import { BuildProgressPanel } from './components/BuildProgressPanel';
import { SourceExplorerView } from './components/SourceExplorerView';
import { ToolchainView } from './components/ToolchainView';
import { SettingsView } from './components/SettingsView';
import {
  formatBytes,
  sanitizeDisplayName,
  toAppId,
  toAppSlug,
  toStartupWMClass,
} from './shared/sanitize';
import { inspectZipBytes, repackCleanZipBlob } from './shared/zipInspector';
import {
  applyAppearanceToDocument,
  DEFAULT_APPEARANCE,
  hasSavedLocalAppearance,
  loadAppearanceSettings,
  saveAppearanceSettings,
  type AppearanceSettings,
} from './shared/theme';
import type {
  BootstrapActionItem,
  BootstrapStreamEvent,
  BuildLogEntry,
  BuildSessionResult,
  BuildStepStatus,
  DesktopRuntime,
  EnvironmentReport,
  LinuxCategory,
  ProjectInspection,
  TargetId,
} from './shared/types';

type ActiveTab = 'builder' | 'sources' | 'toolchain' | 'settings';

const INITIAL_STEPS: BuildStepStatus[] = [
  { id: 'extract', label: 'Extracting ZIP', state: 'pending' },
  { id: 'inspect', label: 'Inspecting Project', state: 'pending' },
  { id: 'inject', label: 'Injecting Wrapper', state: 'pending' },
  { id: 'icons', label: 'Converting Icons', state: 'pending' },
  { id: 'package', label: 'Compiling Target', state: 'pending' },
];

const LINUX_CATEGORIES: LinuxCategory[] = [
  'Utility',
  'Development',
  'Productivity',
  'Graphics',
  'Network',
];

export default function App() {
  // Appearance & Theme state
  const [appearance, setAppearance] = useState<AppearanceSettings>(() =>
    loadAppearanceSettings()
  );
  const [isDark, setIsDark] = useState<boolean>(() =>
    applyAppearanceToDocument(loadAppearanceSettings())
  );
  const userEditedAppearanceRef = useRef(false);

  useEffect(() => {
    const darkNow = applyAppearanceToDocument(appearance);
    setIsDark(darkNow);
    saveAppearanceSettings(appearance);

    if (appearance.colorMode !== 'system' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => {
      setIsDark(applyAppearanceToDocument(appearance));
    };
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [appearance]);

  // Hydrate saved theme/appearance from persistent disk settings.json if localStorage was empty or reset
  useEffect(() => {
    let active = true;
    fetch('/api/settings')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { appearance?: AppearanceSettings } | null) => {
        if (!active || !data?.appearance || userEditedAppearanceRef.current) return;
        const localSaved = hasSavedLocalAppearance();
        const localNow = loadAppearanceSettings();
        const localIsDefault =
          localNow.colorMode === DEFAULT_APPEARANCE.colorMode &&
          localNow.accentTheme === DEFAULT_APPEARANCE.accentTheme &&
          localNow.density === DEFAULT_APPEARANCE.density &&
          localNow.radius === DEFAULT_APPEARANCE.radius;
        if (!localSaved || localIsDefault) {
          setAppearance(data.appearance);
          saveAppearanceSettings(data.appearance);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const handleChangeAppearance = useCallback((next: AppearanceSettings) => {
    userEditedAppearanceRef.current = true;
    setAppearance(next);
    saveAppearanceSettings(next);
    fetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appearance: next }),
    }).catch(() => undefined);
  }, []);

  const handleToggleDarkQuick = () => {
    handleChangeAppearance({
      ...appearance,
      colorMode: isDark ? 'light' : 'dark',
    });
  };

  const [environment, setEnvironment] = useState<EnvironmentReport | null>(null);
  const [envError, setEnvError] = useState<string | null>(null);
  const [splashDone, setSplashDone] = useState(false);

  // Launch bootstrapper state
  const [bootstrapping, setBootstrapping] = useState(false);
  const [bootstrapProgress, setBootstrapProgress] = useState(8);
  const [bootstrapStageLabel, setBootstrapStageLabel] = useState('Starting environment check...');
  const [bootstrapStageDetail, setBootstrapStageDetail] = useState('Inspecting CPU, memory, OS, and compatible binaries...');
  const [bootstrapActions, setBootstrapActions] = useState<BootstrapActionItem[]>([]);
  const [bootstrapSummary, setBootstrapSummary] = useState<string | null>(null);
  const [bootstrapOffline, setBootstrapOffline] = useState(false);
  const [bootstrapComplete, setBootstrapComplete] = useState(false);

  const [activeTab, setActiveTab] = useState<ActiveTab>('builder');

  // ZIP state
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [zipUploadBlob, setZipUploadBlob] = useState<Blob | null>(null);
  const [usingSample, setUsingSample] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [inspection, setInspection] = useState<ProjectInspection | null>(null);
  const [runtimeOverride, setRuntimeOverride] = useState<DesktopRuntime | null>(null);
  const [zipError, setZipError] = useState<string | null>(null);
  const [zipDragging, setZipDragging] = useState(false);

  const effectiveRuntime: DesktopRuntime =
    runtimeOverride || inspection?.runtime || 'electron';

  // Icon state
  const [iconFile, setIconFile] = useState<File | null>(null);
  const [iconUploadBlob, setIconUploadBlob] = useState<Blob | null>(null);
  const [iconPreviewUrl, setIconPreviewUrl] = useState<string>('/api/default-icon');
  const [iconDims, setIconDims] = useState<{ width: number; height: number } | null>({
    width: 512,
    height: 512,
  });
  const [iconMeta, setIconMeta] = useState<{
    sourceWidth: number;
    sourceHeight: number;
    sourceFormat: string;
    converted: boolean;
  } | null>(null);
  const [iconError, setIconError] = useState<string | null>(null);
  const [iconDragging, setIconDragging] = useState(false);

  // Configuration state
  const [appName, setAppName] = useState('');
  const [selectedTargets, setSelectedTargets] = useState<TargetId[]>(['linux-appimage']);
  const [lastSingleTarget, setLastSingleTarget] = useState<TargetId>('linux-appimage');
  const [linuxCategory, setLinuxCategory] = useState<LinuxCategory>('Utility');
  const [includeDesktopHelper, setIncludeDesktopHelper] = useState(true);
  const [patchViteBase, setPatchViteBase] = useState(true);

  // Build pipeline state
  const [isBuilding, setIsBuilding] = useState(false);
  const [steps, setSteps] = useState<BuildStepStatus[]>(INITIAL_STEPS);
  const [logs, setLogs] = useState<BuildLogEntry[]>([]);
  const [buildError, setBuildError] = useState<string | null>(null);
  const [buildResult, setBuildResult] = useState<BuildSessionResult | null>(null);

  const zipInputRef = useRef<HTMLInputElement>(null);
  const iconInputRef = useRef<HTMLInputElement>(null);
  const customPreviewUrlRef = useRef<string | null>(null);
  const autoEnterTimerRef = useRef<number | null>(null);

  const runBootstrapSequence = useCallback(async (autoEnterSplash: boolean) => {
    setEnvError(null);
    setBootstrapping(true);
    setBootstrapActions([]);
    setBootstrapSummary(null);
    setBootstrapComplete(false);
    setBootstrapProgress(10);
    setBootstrapStageLabel('Inspecting hardware & compatibility');
    setBootstrapStageDetail('Detecting CPU architecture, core count, memory, and disk space...');

    try {
      fetch('/api/environment')
        .then((r) => (r.ok ? (r.json() as Promise<EnvironmentReport>) : null))
        .then((data) => {
          if (data) {
            setEnvironment(data);
            setSelectedTargets((prev) => (prev.length ? prev : [data.defaultTarget]));
          }
        })
        .catch(() => undefined);

      const res = await fetch('/api/toolchain/bootstrap', { method: 'POST' });
      if (!res.ok || !res.body) {
        throw new Error('Unable to run startup hardware & toolchain bootstrap.');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;
          const event = JSON.parse(line) as BootstrapStreamEvent;

          if (event.type === 'progress') {
            setBootstrapStageLabel(event.label);
            setBootstrapStageDetail(event.detail);
            setBootstrapProgress(event.percent);
          } else if (event.type === 'action') {
            setBootstrapActions((prev) => [...prev, event.item]);
          } else if (event.type === 'complete') {
            setEnvironment(event.environment);
            setLastSingleTarget(event.environment.defaultTarget);
            setSelectedTargets([event.environment.defaultTarget]);
            setBootstrapActions(event.actions);
            setBootstrapSummary(event.summary);
            setBootstrapOffline(event.offline);
            setBootstrapProgress(100);
            setBootstrapStageLabel('Environment verified');
            setBootstrapComplete(true);

            if (autoEnterSplash) {
              if (autoEnterTimerRef.current) {
                window.clearTimeout(autoEnterTimerRef.current);
              }
              autoEnterTimerRef.current = window.setTimeout(() => {
                setSplashDone(true);
              }, 900);
            }
          } else if (event.type === 'error') {
            setEnvError(event.message);
          }
        }
      }
    } catch (err) {
      setEnvError(err instanceof Error ? err.message : 'Startup bootstrap failed.');
    } finally {
      setBootstrapping(false);
    }
  }, []);

  useEffect(() => {
    runBootstrapSequence(false);
    return () => {
      if (autoEnterTimerRef.current) {
        window.clearTimeout(autoEnterTimerRef.current);
      }
      if (customPreviewUrlRef.current) {
        URL.revokeObjectURL(customPreviewUrlRef.current);
      }
    };
  }, [runBootstrapSequence]);

  const sanitizedName = useMemo(() => sanitizeDisplayName(appName), [appName]);
  const appSlug = useMemo(() => toAppSlug(sanitizedName), [sanitizedName]);
  const startupWmClass = useMemo(() => toStartupWMClass(sanitizedName), [sanitizedName]);
  const appId = useMemo(() => toAppId(appSlug), [appSlug]);

  const isLinuxSelected = selectedTargets.includes('linux-appimage');

  const inspectUploadedZip = async (file: File | null, sample = false) => {
    setZipError(null);
    setInspecting(true);
    setBuildResult(null);
    setBuildError(null);
    setSteps(INITIAL_STEPS);
    setLogs([]);

    try {
      if (file) {
        const rawBytes = await file.arrayBuffer();
        if (rawBytes.byteLength === 0) {
          throw new Error('The selected .zip file is empty (0 bytes).');
        }
        const { inspection: localInspection, skippedBloatDirs } = await inspectZipBytes(
          rawBytes,
          file.name,
          file.size
        );
        const preparedBlob =
          skippedBloatDirs.length > 0
            ? await repackCleanZipBlob(rawBytes)
            : new Blob([rawBytes], { type: 'application/zip' });

        setZipFile(file);
        setZipUploadBlob(preparedBlob);
        setUsingSample(false);
        setInspection(localInspection);
        setRuntimeOverride(null);
        setAppName(localInspection.detectedName);
        setPatchViteBase(localInspection.framework === 'vite');
        return;
      }

      if (sample) {
        let lastErr: unknown = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const res = await fetch('/api/inspect-zip', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ useSample: 'true' }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Could not load sample ZIP.');
            const result = data as ProjectInspection;
            setZipFile(null);
            setZipUploadBlob(null);
            setUsingSample(true);
            setInspection(result);
            setRuntimeOverride(null);
            setAppName(result.detectedName);
            setPatchViteBase(result.framework === 'vite');
            return;
          } catch (err) {
            lastErr = err;
            if (attempt === 0) {
              await new Promise((r) => setTimeout(r, 350));
            }
          }
        }
        throw lastErr instanceof Error ? lastErr : new Error('Could not reach build server.');
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.message === 'Failed to fetch'
          ? 'Could not connect to the local app server. Wait a moment or reload the page and try again.'
          : err instanceof Error
            ? err.message
            : 'Invalid ZIP archive.';
      setZipError(msg);
      setInspection(null);
      setRuntimeOverride(null);
      setZipFile(null);
      setZipUploadBlob(null);
      setUsingSample(false);
    } finally {
      setInspecting(false);
    }
  };

  const handleZipSelected = (file: File | undefined) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.zip') && file.type !== 'application/zip' && file.type !== 'application/x-zip-compressed') {
      setZipError('Please upload a Project .zip archive.');
      return;
    }
    inspectUploadedZip(file, false);
  };

  const handleClearZip = () => {
    setZipFile(null);
    setZipUploadBlob(null);
    setUsingSample(false);
    setInspection(null);
    setRuntimeOverride(null);
    setZipError(null);
    setAppName('');
    setBuildResult(null);
    setBuildError(null);
    setSteps(INITIAL_STEPS);
    setLogs([]);
  };

  const handleIconSelected = async (file: File | undefined) => {
    if (!file) return;
    setIconError(null);
    const isSupportedExt = /\.(png|jpe?g)$/i.test(file.name);
    const isSupportedMime = file.type === 'image/png' || file.type === 'image/jpeg';
    if (!isSupportedExt && !isSupportedMime) {
      setIconError('Please choose a .png, .jpg, or .jpeg image file.');
      return;
    }

    try {
      const iconBytes = await file.arrayBuffer();
      const safeBlob = new Blob([iconBytes], { type: file.type || 'image/png' });
      const formData = new FormData();
      formData.append('iconPng', safeBlob, file.name);
      const res = await fetch('/api/validate-icon', {
        method: 'POST',
        body: formData,
      });
      const data = (await res.json()) as {
        valid: boolean;
        width: number;
        height: number;
        sourceWidth?: number;
        sourceHeight?: number;
        sourceFormat?: string;
        converted?: boolean;
        previewDataUrl?: string;
        error?: string;
      };
      if (!res.ok || !data.valid) {
        setIconError(data.error || 'Could not convert image into a 512×512px app icon.');
        return;
      }

      if (customPreviewUrlRef.current) {
        URL.revokeObjectURL(customPreviewUrlRef.current);
        customPreviewUrlRef.current = null;
      }
      let nextPreviewUrl = data.previewDataUrl;
      if (!nextPreviewUrl) {
        nextPreviewUrl = URL.createObjectURL(safeBlob);
        customPreviewUrlRef.current = nextPreviewUrl;
      }
      setIconFile(file);
      setIconUploadBlob(safeBlob);
      setIconPreviewUrl(nextPreviewUrl);
      setIconDims({ width: data.width, height: data.height });
      setIconMeta(
        typeof data.sourceWidth === 'number' && typeof data.sourceHeight === 'number'
          ? {
              sourceWidth: data.sourceWidth,
              sourceHeight: data.sourceHeight,
              sourceFormat: data.sourceFormat || 'image',
              converted: Boolean(data.converted),
            }
          : null
      );
    } catch {
      setIconError('Could not validate or convert icon file.');
    }
  };

  const handleResetIcon = () => {
    if (customPreviewUrlRef.current) {
      URL.revokeObjectURL(customPreviewUrlRef.current);
      customPreviewUrlRef.current = null;
    }
    setIconFile(null);
    setIconUploadBlob(null);
    setIconPreviewUrl('/api/default-icon');
    setIconDims({ width: 512, height: 512 });
    setIconMeta(null);
    setIconError(null);
  };

  const handleToggleTarget = (id: TargetId, available: boolean) => {
    if (!available) return;
    setLastSingleTarget(id);
    setSelectedTargets([id]);
  };

  const uploadLargeZipInChunks = async (blob: Blob): Promise<string> => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const idBytes = new Uint8Array(12);
    crypto.getRandomValues(idBytes);
    const uploadId = Array.from(idBytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const chunkSize = 6 * 1024 * 1024; // 6 MB stays safely under Cloud Run's 32 MB limit
    const totalChunks = Math.ceil(bytes.byteLength / chunkSize);

    for (let idx = 0; idx < totalChunks; idx++) {
      const slice = bytes.subarray(idx * chunkSize, Math.min(bytes.byteLength, (idx + 1) * chunkSize));
      let uploaded = false;
      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 2 && !uploaded; attempt++) {
        try {
          const chunkRes = await fetch(`/api/build-uploads/${uploadId}/chunk?index=${idx}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: slice,
          });
          if (!chunkRes.ok) {
            const errJson = (await chunkRes.json().catch(() => ({}))) as { error?: string };
            throw new Error(errJson.error || `Chunk upload ${idx + 1}/${totalChunks} failed.`);
          }
          uploaded = true;
        } catch (err) {
          lastErr = err;
          if (attempt === 0) await new Promise((r) => setTimeout(r, 300));
        }
      }
      if (!uploaded) {
        throw lastErr instanceof Error ? lastErr : new Error('Chunked archive upload failed.');
      }
    }
    return uploadId;
  };

  const handleStartBuild = async () => {
    if (!inspection || isBuilding) return;

    setIsBuilding(true);
    setBuildError(null);
    setBuildResult(null);
    setLogs([]);
    setSteps(INITIAL_STEPS.map((s) => ({ ...s, state: 'pending', detail: undefined })));

    try {
      const formData = new FormData();
      if (zipFile) {
        const payloadBlob =
          zipUploadBlob || new Blob([await zipFile.arrayBuffer()], { type: 'application/zip' });
        if (payloadBlob.size > 15 * 1024 * 1024) {
          const uploadId = await uploadLargeZipInChunks(payloadBlob);
          formData.append('uploadedZipId', uploadId);
          formData.append('originalZipName', zipFile.name);
        } else {
          formData.append('projectZip', payloadBlob, zipFile.name);
        }
      } else if (usingSample) {
        formData.append('useSample', 'true');
      }
      if (iconFile) {
        const safeIconBlob =
          iconUploadBlob || new Blob([await iconFile.arrayBuffer()], { type: iconFile.type || 'image/png' });
        formData.append('iconPng', safeIconBlob, iconFile.name);
      }

      formData.append(
        'config',
        JSON.stringify({
          appName: sanitizedName || inspection.detectedName,
          appSlug,
          startupWmClass,
          appId,
          version: inspection.packageVersion || '1.0.0',
          targets: selectedTargets,
          linuxCategory,
          includeDesktopHelper: effectiveRuntime === 'tauri' ? false : includeDesktopHelper,
          patchViteBase: effectiveRuntime === 'tauri' ? false : patchViteBase,
          runtime: effectiveRuntime,
        })
      );

      const response = await fetch('/api/build', {
        method: 'POST',
        body: formData,
      });

      if (!response.ok || !response.body) {
        throw new Error('Build service failed to start.');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;
          const event = JSON.parse(line) as
            | { type: 'step'; id: string; state: 'active' | 'done' | 'error'; detail?: string }
            | { type: 'log'; entry: BuildLogEntry }
            | { type: 'complete'; result: BuildSessionResult }
            | { type: 'error'; message: string };

          if (event.type === 'step') {
            setSteps((prev) =>
              prev.map((s) =>
                s.id === event.id
                  ? { ...s, state: event.state, detail: event.detail ?? s.detail }
                  : s
              )
            );
          } else if (event.type === 'log') {
            setLogs((prev) => [...prev, event.entry]);
          } else if (event.type === 'complete') {
            setBuildResult(event.result);
          } else if (event.type === 'error') {
            setBuildError(event.message);
            setSteps((prev) =>
              prev.map((s) => (s.state === 'active' ? { ...s, state: 'error' } : s))
            );
          }
        }
      }
    } catch (err) {
      setBuildError(err instanceof Error ? err.message : 'Unexpected build error.');
    } finally {
      setIsBuilding(false);
    }
  };

  if (!splashDone || !environment) {
    return (
      <StartupSplash
        environment={environment}
        progress={bootstrapProgress}
        stageLabel={bootstrapStageLabel}
        stageDetail={bootstrapStageDetail}
        actions={bootstrapActions}
        summary={bootstrapSummary}
        offline={bootstrapOffline}
        error={envError}
        isComplete={bootstrapComplete}
        onRetry={() => runBootstrapSequence(false)}
        onEnterWorkspace={() => {
          if (autoEnterTimerRef.current) {
            window.clearTimeout(autoEnterTimerRef.current);
          }
          setSplashDone(true);
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[var(--canvas)] text-[var(--ink)] flex flex-col">
      {/* Three-Zone Top Bar */}
      <header className="sticky top-0 z-30 bg-[var(--surface)]/95 backdrop-blur-sm border-b border-[var(--border-color)]">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6 py-2.5 md:py-0 md:h-16 flex flex-wrap md:flex-nowrap items-center justify-between gap-x-6 gap-y-2 md:gap-8">
          {/* Zone 1: Brand Title */}
          <button
            type="button"
            onClick={() => setActiveTab('builder')}
            className="order-1 flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 min-w-0 cursor-pointer"
          >
            <AppLogo className="w-7 h-7 shrink-0" />
            <span className="text-base font-semibold tracking-tight text-[var(--ink)] font-[var(--font-display)] truncate">
              ProjectAppmaker
            </span>
          </button>

          {/* Zone 2: Clean Single-Line Nav Links */}
          <nav
            className="order-3 md:order-2 w-full md:w-auto flex items-center gap-5 sm:gap-6 border-t border-[var(--divider)] pt-2 md:border-t-0 md:pt-0 overflow-x-auto"
            aria-label="Primary navigation"
          >
            {(
              [
                { id: 'builder', label: 'Builder' },
                { id: 'sources', label: 'Source Files' },
                { id: 'toolchain', label: 'Toolchain' },
                { id: 'settings', label: 'Settings' },
              ] as { id: ActiveTab; label: string }[]
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`py-1 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'border-[var(--accent)] text-[var(--ink)]'
                      : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Quick Light/Dark Toggle */}
          <div className="order-2 md:order-3 flex items-center shrink-0">
            <button
              type="button"
              onClick={handleToggleDarkQuick}
              aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink)] bg-[var(--surface)] border border-[var(--border-strong)] app-control hover:bg-[var(--surface-muted)] transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{isDark ? 'Light' : 'Dark'}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1200px] w-full mx-auto px-4 sm:px-6 py-6 sm:py-7">
        {/* Compact Unboxed Status Summary Line */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pb-5 mb-6 border-b border-[var(--border-color)] text-xs text-[var(--ink-muted)]">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono tabular-nums min-w-0">
            <span className="text-[var(--ink)] font-medium">
              Node v{environment.nodeVersion}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {environment.hardware.nodeTargetTuple} ({environment.hardware.cpuCores}c / {environment.hardware.totalMemoryGb} GB)
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {environment.isContainer || !environment.fuseAvailable
                ? 'Container mode (--no-sandbox)'
                : 'Native FUSE'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="text-[#15803D] dark:text-[#4ADE80]">AppImage/Builder Ready</span>
          </div>

          {bootstrapSummary && (
            <span className="text-xs font-medium text-[#15803D] dark:text-[#4ADE80] min-w-0">
              {bootstrapSummary}
            </span>
          )}
        </div>

        {activeTab === 'sources' && <SourceExplorerView />}

        {activeTab === 'toolchain' && (
          <ToolchainView
            environment={environment}
            bootstrapActions={bootstrapActions}
            bootstrapSummary={bootstrapSummary}
            bootstrapping={bootstrapping}
            onRunBootstrap={() => runBootstrapSequence(false)}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsView
            appearance={appearance}
            isDark={isDark}
            onChangeAppearance={handleChangeAppearance}
          />
        )}

        {activeTab === 'builder' && (
          <>
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left Column: Project ZIP Drop Zone + Inspection + Target Icon */}
              <div className="lg:col-span-7 space-y-6 min-w-0">
                {/* Drop Zone Card */}
                <section className="app-surface app-card-pad border">
                  <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
                    <div className="min-w-0">
                      <h1 className="text-lg font-semibold tracking-tight text-[var(--ink)]">
                        1. Project Archive
                      </h1>
                      <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                        Upload a Project <span className="font-mono">.zip</span> export to configure and wrap it for desktop.
                      </p>
                    </div>

                    {!inspection && (
                      <button
                        type="button"
                        onClick={() => inspectUploadedZip(null, true)}
                        disabled={inspecting}
                        className="px-3 py-1.5 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)] app-control transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Load Sample ZIP
                      </button>
                    )}
                  </div>

                  <input
                    ref={zipInputRef}
                    type="file"
                    accept=".zip,application/zip,application/x-zip-compressed"
                    className="hidden"
                    onChange={(e) => {
                      handleZipSelected(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />

                  {!inspection ? (
                    <div
                      onDragOver={(e) => {
                        e.preventDefault();
                        setZipDragging(true);
                      }}
                      onDragLeave={() => setZipDragging(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setZipDragging(false);
                        handleZipSelected(e.dataTransfer.files?.[0]);
                      }}
                      onClick={() => zipInputRef.current?.click()}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          zipInputRef.current?.click();
                        }
                      }}
                      className={`border-2 border-dashed app-control px-6 py-12 text-center transition-colors cursor-pointer ${
                        zipDragging
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-strong)] bg-[var(--surface-subtle)] hover:border-[var(--accent)]'
                      }`}
                    >
                      <div className="w-11 h-11 mx-auto app-control bg-[var(--surface)] border border-[var(--border-color)] flex items-center justify-center text-[var(--accent)]">
                        {inspecting ? (
                          <Loader2 className="w-5 h-5 animate-spin" />
                        ) : (
                          <Archive className="w-5 h-5" />
                        )}
                      </div>
                      <p className="mt-3.5 text-sm font-medium text-[var(--ink)]">
                        {inspecting
                          ? 'Inspecting archive structure...'
                          : 'Drop your Project .zip here'}
                      </p>
                      <p className="mt-1 text-xs text-[var(--ink-muted)]">
                        or click to browse local files · max 100 MB · auto-strips node_modules & unwraps folders
                      </p>
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--divider)]">
                      <div className="pb-4 flex items-start justify-between gap-4">
                        <div className="flex items-start gap-3 min-w-0">
                          <div className="w-10 h-10 app-control bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
                            <FileArchive className="w-5 h-5" />
                          </div>
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-[var(--ink)] truncate">
                              {inspection.fileName}
                              {usingSample && (
                                <span className="ml-2 text-xs font-normal text-[var(--ink-muted)]">
                                  (Sample)
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-[var(--ink-muted)] font-mono tabular-nums mt-0.5">
                              {formatBytes(inspection.fileSizeBytes)} · {inspection.totalFiles} files · {inspection.frameworkLabel}
                            </div>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={handleClearZip}
                          aria-label="Remove project ZIP"
                          className="p-1.5 text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-muted)] app-control transition-colors cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>

                      <dl className="py-3.5 grid grid-cols-2 sm:grid-cols-3 gap-y-3 gap-x-4 text-xs">
                        <div>
                          <dt className="text-[var(--ink-muted)]">Output Directory</dt>
                          <dd className="font-mono text-[var(--ink)] mt-0.5">
                            {inspection.outputDir}/
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[var(--ink-muted)]">Nested Root</dt>
                          <dd className="font-mono text-[var(--ink)] mt-0.5 truncate">
                            {inspection.unwrappedRootDir
                              ? `Unwrapped ${inspection.unwrappedRootDir}/`
                              : 'None'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[var(--ink-muted)]">
                            {inspection.runtime === 'tauri' ? 'Tauri Config' : 'Entry Point'}
                          </dt>
                          <dd className="font-mono text-[var(--ink)] mt-0.5 truncate">
                            {inspection.runtime === 'tauri'
                              ? inspection.tauriConfigFile || 'tauri.conf.json'
                              : inspection.hasIndexHtml
                                ? 'index.html found'
                                : 'Missing index.html'}
                          </dd>
                        </div>
                      </dl>

                      {inspection.warnings.length > 0 && (
                        <div className="pt-3.5 space-y-1.5">
                          {inspection.warnings.map((warn, idx) => (
                            <p
                              key={idx}
                              className="text-xs text-[var(--ink-secondary)] flex items-start gap-2"
                            >
                              <Info className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                              <span>{warn}</span>
                            </p>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {zipError && (
                    <p className="mt-3 text-xs text-[#B91C1C] dark:text-[#FCA5A5] flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      {zipError}
                    </p>
                  )}
                </section>

                {/* Target App Icon Card */}
                <section className="app-surface app-card-pad border">
                  <div className="flex items-center justify-between gap-4 mb-4">
                    <div>
                      <h2 className="text-lg font-semibold tracking-tight text-[var(--ink)]">
                        2. Target App Icon
                      </h2>
                      <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                        PNG, JPG, or JPEG. Automatically converted to 512×512 PNG, <span className="font-mono">.ico</span>, <span className="font-mono">.icns</span>, and 7 Linux freedesktop sizes.
                      </p>
                    </div>
                    {iconFile && (
                      <button
                        type="button"
                        onClick={handleResetIcon}
                        className="text-xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer whitespace-nowrap"
                      >
                        Use Default
                      </button>
                    )}
                  </div>

                  <input
                    ref={iconInputRef}
                    type="file"
                    accept="image/png,image/jpeg,.png,.jpg,.jpeg"
                    className="hidden"
                    onChange={(e) => {
                      handleIconSelected(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />

                  <div className="flex flex-col sm:flex-row sm:items-center gap-5">
                    <div
                      onDragOver={(e) => {
                        e.preventDefault();
                        setIconDragging(true);
                      }}
                      onDragLeave={() => setIconDragging(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setIconDragging(false);
                        handleIconSelected(e.dataTransfer.files?.[0]);
                      }}
                      onClick={() => iconInputRef.current?.click()}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          iconInputRef.current?.click();
                        }
                      }}
                      className={`w-24 h-24 app-control border-2 border-dashed flex items-center justify-center overflow-hidden shrink-0 cursor-pointer transition-colors ${
                        iconDragging
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-strong)] bg-[var(--surface-subtle)] hover:border-[var(--accent)]'
                      }`}
                      title="Click or drop a PNG, JPG, or JPEG icon"
                    >
                      <img
                        src={iconPreviewUrl}
                        alt="Target application icon preview"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-contain p-1.5"
                      />
                    </div>

                    <div className="flex-1 min-w-0 space-y-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => iconInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[var(--ink)] bg-[var(--surface)] border border-[var(--border-strong)] app-control hover:bg-[var(--surface-muted)] transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <Upload className="w-3.5 h-3.5" />
                          {iconFile ? 'Replace Icon' : 'Choose Icon'}
                        </button>
                        <span className="text-xs text-[var(--ink-muted)] font-mono tabular-nums truncate">
                          {iconFile
                            ? iconMeta?.converted
                              ? `${iconFile.name} · ${iconMeta.sourceWidth}×${iconMeta.sourceHeight}px ${iconMeta.sourceFormat.toUpperCase()} → 512×512px PNG`
                              : `${iconFile.name} · ${iconDims?.width}×${iconDims?.height}px`
                            : 'Default Appmaker emblem (512×512px)'}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--ink-muted)] font-mono">
                        <span className="inline-flex items-center gap-1">
                          <ImageIcon className="w-3 h-3 shrink-0" />
                          icon.ico
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <ImageIcon className="w-3 h-3 shrink-0" />
                          icon.icns
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <ImageIcon className="w-3 h-3 shrink-0" />
                          16px–512px PNG
                        </span>
                      </div>

                      {iconError && (
                        <p className="text-xs text-[#B91C1C] dark:text-[#FCA5A5] flex items-center gap-1.5">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          {iconError}
                        </p>
                      )}
                    </div>
                  </div>
                </section>
              </div>

              {/* Right Column: Configuration Form & Build Action */}
              <aside className="lg:col-span-5 app-surface app-card-pad border space-y-5 min-w-0">
                <div>
                  <h2 className="text-lg font-semibold tracking-tight text-[var(--ink)]">
                    3. Build Configuration
                  </h2>
                  <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                    Target metadata, output formats, and desktop wrapper options.
                  </p>
                </div>

                {/* Target App Name */}
                <div className="space-y-1.5">
                  <label
                    htmlFor="target-app-name"
                    className="block text-xs font-medium text-[var(--ink-secondary)]"
                  >
                    Target App Name
                  </label>
                  <input
                    id="target-app-name"
                    type="text"
                    value={appName}
                    onChange={(e) => setAppName(e.target.value)}
                    placeholder="e.g. Prompt Notes Studio"
                    className="w-full px-3 py-2 text-sm text-[var(--ink)] bg-[var(--surface)] border border-[var(--border-strong)] app-control focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/25 focus:border-[var(--accent)] transition-shadow placeholder:text-[var(--ink-muted)]"
                  />
                  <div className="text-[11px] text-[var(--ink-muted)] font-mono flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span>slug: {appSlug}</span>
                    <span aria-hidden="true">·</span>
                    <span>WMClass: {startupWmClass}</span>
                  </div>
                </div>

                {/* Target Output Selection */}
                <div className="space-y-2.5 pt-2 border-t border-[var(--divider)]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[var(--ink-secondary)]">
                      Target Output Selection
                    </span>
                  </div>

                  <div className="space-y-2">
                    {environment.targets.map((target) => {
                      const selected = selectedTargets.includes(target.id);
                      const disabled = !target.available;
                      return (
                        <button
                          key={target.id}
                          type="button"
                          disabled={disabled}
                          aria-pressed={selected}
                          title={target.reason || target.description}
                          onClick={() => handleToggleTarget(target.id, target.available)}
                          className={`w-full text-left px-3.5 py-2.5 app-control border transition-colors flex items-start justify-between gap-3 ${
                            !target.available
                              ? 'border-[var(--border-color)] bg-[var(--surface-subtle)] opacity-55 cursor-not-allowed'
                              : selected
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] cursor-pointer'
                                : 'border-[var(--border-color)] bg-[var(--surface)] hover:border-[var(--border-strong)] cursor-pointer'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="text-sm font-medium text-[var(--ink)]">
                              {target.label}
                            </div>
                            <div className="text-[11px] text-[var(--ink-muted)] mt-0.5 leading-snug break-words">
                              {target.reason || target.description}
                            </div>
                          </div>
                          <span
                            className={`mt-0.5 w-4 h-4 rounded-full shrink-0 flex items-center justify-center border ${
                              selected
                                ? 'bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-fg)]'
                                : 'border-[var(--border-strong)] bg-[var(--surface)]'
                            }`}
                          >
                            {selected && (
                              <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent-fg)]" />
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Linux AppImage Options */}
                {isLinuxSelected && effectiveRuntime !== 'tauri' && (
                  <div className="space-y-3 pt-3 border-t border-[var(--divider)]">
                    <div className="text-xs font-medium text-[var(--ink)]">
                      Linux .AppImage Options
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="linux-category"
                        className="block text-xs text-[var(--ink-secondary)]"
                      >
                        Desktop Category
                      </label>
                      <select
                        id="linux-category"
                        value={linuxCategory}
                        onChange={(e) => setLinuxCategory(e.target.value as LinuxCategory)}
                        className="w-full px-3 py-2 text-sm text-[var(--ink)] bg-[var(--surface)] border border-[var(--border-strong)] app-control focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/25 focus:border-[var(--accent)]"
                      >
                        {LINUX_CATEGORIES.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </select>
                    </div>

                    <label className="flex items-start gap-2.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={includeDesktopHelper}
                        onChange={(e) => setIncludeDesktopHelper(e.target.checked)}
                        className="mt-0.5 rounded border-[var(--border-strong)] accent-[var(--accent)]"
                      />
                      <span className="text-xs text-[var(--ink-secondary)] leading-snug">
                        Include desktop integration helper (<span className="font-mono">install-{appSlug}.sh</span> + <span className="font-mono">.desktop</span> with <span className="font-mono">--uninstall</span>)
                      </span>
                    </label>
                  </div>
                )}

                {/* Wrapper Patches / Runtime Mode */}
                {inspection?.runtime === 'tauri' ? (
                  <div className="space-y-2.5 pt-3 border-t border-[var(--divider)]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-[var(--ink)]">
                        {effectiveRuntime === 'tauri'
                          ? `Runtime: Tauri ${inspection.tauriVersion || 'v2'} (Rust)`
                          : 'Runtime: Electron (Override)'}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setRuntimeOverride(effectiveRuntime === 'tauri' ? 'electron' : 'tauri')
                        }
                        className="text-[11px] font-medium text-[var(--accent)] hover:underline whitespace-nowrap cursor-pointer"
                      >
                        {effectiveRuntime === 'tauri' ? 'Use Electron instead' : 'Use Tauri'}
                      </button>
                    </div>
                    <p className="text-xs text-[var(--ink-muted)] leading-snug">
                      {effectiveRuntime === 'tauri' ? (
                        <>
                          Preserves native <span className="font-mono">src-tauri/</span> Rust code, updates <span className="font-mono">tauri.conf.json</span> &amp; icons, and auto-installs Rust (<span className="font-mono">rustup</span>) if missing on desktop hosts.
                        </>
                      ) : (
                        <>
                          Wraps your built web output with Electron instead of compiling Rust. Native <span className="font-mono">src-tauri/</span> IPC APIs will not run under Electron.
                        </>
                      )}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5 pt-3 border-t border-[var(--divider)]">
                    <div className="text-xs font-medium text-[var(--ink)]">
                      Wrapper Injections
                    </div>
                    <label className="flex items-start gap-2.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={patchViteBase}
                        onChange={(e) => setPatchViteBase(e.target.checked)}
                        className="mt-0.5 rounded border-[var(--border-strong)] accent-[var(--accent)]"
                      />
                      <span className="text-xs text-[var(--ink-secondary)] leading-snug">
                        Enforce <span className="font-mono">base: &apos;./&apos;</span> in Vite config for <span className="font-mono">file://</span> paths
                      </span>
                    </label>
                  </div>
                )}

                {/* Primary Build Button */}
                <div className="pt-2">
                  <button
                    type="button"
                    disabled={!inspection || isBuilding}
                    onClick={handleStartBuild}
                    className="w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-medium app-btn-primary disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
                  >
                    {isBuilding ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Building Desktop Bundle...
                      </>
                    ) : (
                      <>
                        <Package className="w-4 h-4" />
                        {selectedTargets.length > 1
                          ? `Build Selected Targets (${selectedTargets.length})`
                          : 'Build Desktop App'}
                      </>
                    )}
                  </button>
                  {!inspection && (
                    <p className="mt-2 text-center text-[11px] text-[var(--ink-muted)]">
                      Drop a project .zip or click &ldquo;Load Sample ZIP&rdquo; to begin.
                    </p>
                  )}
                  {inspection && buildResult && buildResult.artifacts.length > 0 && (
                    <p className="mt-2 text-center text-[11px] text-[#15803D] dark:text-[#4ADE80] flex items-center justify-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {buildResult.artifacts.length === 1
                        ? `Compiled ${buildResult.artifacts[0].fileName} — ready to download below.`
                        : `${buildResult.artifacts.length} desktop executables compiled — ready to download below.`}
                    </p>
                  )}
                  {inspection && buildResult && buildResult.artifacts.length === 0 && (
                    <p className="mt-2 text-center text-[11px] text-[#B45309] dark:text-[#FBBF24]">
                      Target requires native host OS to compile — see details below.
                    </p>
                  )}
                </div>
              </aside>
            </div>

            <BuildProgressPanel
              hostPlatform={environment.platform}
              runtime={effectiveRuntime}
              steps={steps}
              logs={logs}
              isBuilding={isBuilding}
              buildError={buildError}
              result={buildResult}
              onReset={() => {
                setBuildResult(null);
                setBuildError(null);
                setLogs([]);
                setSteps(INITIAL_STEPS);
              }}
            />
          </>
        )}
      </main>
    </div>
  );
}
