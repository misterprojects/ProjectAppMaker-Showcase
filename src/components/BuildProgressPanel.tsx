import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  FolderOpen,
  Loader2,
  AlertCircle,
  Copy,
  X,
  FileCode2,
  Image as ImageIcon,
  Terminal,
} from 'lucide-react';
import type {
  BuildLogEntry,
  BuildSessionResult,
  BuildStepStatus,
  DesktopRuntime,
  HostPlatform,
} from '../shared/types';
import { formatBytes } from '../shared/sanitize';

interface BuildProgressPanelProps {
  hostPlatform: HostPlatform;
  runtime?: DesktopRuntime;
  steps: BuildStepStatus[];
  logs: BuildLogEntry[];
  isBuilding: boolean;
  buildError: string | null;
  result: BuildSessionResult | null;
  onReset: () => void;
}

export function BuildProgressPanel({
  hostPlatform,
  runtime,
  steps,
  logs,
  isBuilding,
  buildError,
  result,
  onReset,
}: BuildProgressPanelProps) {
  const [logsExpanded, setLogsExpanded] = useState(true);
  const [inspectOpen, setInspectOpen] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [savingArtifactId, setSavingArtifactId] = useState<string | null>(null);
  const [savedPaths, setSavedPaths] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const logEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (logsExpanded && logEndRef.current) {
      logEndRef.current.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [logs, logsExpanded]);

  const handleCopyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleSaveToMacDownloads = async (buildId: string, artifactId: string) => {
    setSavingArtifactId(artifactId);
    setSaveError(null);
    try {
      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const resp = await fetch(`/api/builds/${buildId}/artifacts/${artifactId}/save-local`, {
            method: 'POST',
          });
          const rawText = await resp.text();
          let data: { savedPath?: string; fileName?: string; error?: string } = {};
          try {
            data = rawText ? (JSON.parse(rawText) as typeof data) : {};
          } catch {
            // Non-JSON error response from server
          }
          if (!resp.ok || !data.savedPath) {
            throw new Error(data.error || rawText || 'Could not save directly to Downloads.');
          }
          setSavedPaths((prev) => ({ ...prev, [artifactId]: data.savedPath! }));
          return;
        } catch (err) {
          lastErr = err;
          if (err instanceof TypeError && attempt === 0) {
            await new Promise((r) => setTimeout(r, 350));
            continue;
          }
          throw err;
        }
      }
      throw lastErr;
    } catch (err) {
      const msg =
        err instanceof Error && err.message === 'Failed to fetch'
          ? 'Could not reach the local server to save this file. Use the .exe download button next to it, or restart the app and try again.'
          : err instanceof Error
            ? err.message
            : 'Failed to save to Downloads.';
      setSaveError(msg);
    } finally {
      setSavingArtifactId(null);
    }
  };

  const hasStarted =
    isBuilding || Boolean(result) || Boolean(buildError) || logs.length > 0;

  if (!hasStarted) return null;

  const hasArtifacts = Boolean(result && result.artifacts.length > 0);
  const primaryArtifact = result && result.artifacts.length === 1 ? result.artifacts[0] : null;
  const macDmgArtifact = result?.artifacts.find((a) => a.targetId === 'mac-dmg') || null;
  const linuxAppImageArtifact = result?.artifacts.find((a) => a.targetId === 'linux-appimage') || null;
  const winExeArtifact =
    result?.artifacts.find((a) => a.targetId === 'win-portable') || null;
  const hasSkipped = Boolean(result && result.skippedTargets.length > 0);

  const isLocalBrowserSession =
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1' ||
      window.location.hostname === '[::1]');

  const canSaveArtifactLocally = (targetId: string) => {
    if (!isLocalBrowserSession) return false;
    if (hostPlatform === 'darwin' && targetId === 'mac-dmg') return true;
    if (hostPlatform === 'linux' && targetId === 'linux-appimage') return true;
    if (hostPlatform === 'win32' && targetId === 'win-portable') return true;
    return false;
  };

  const getLocalSaveLabel = (saved: boolean) => {
    if (hostPlatform === 'darwin') return saved ? 'Saved to Downloads' : 'Save & Reveal in Finder';
    if (hostPlatform === 'win32') return saved ? 'Saved to Downloads' : 'Save & Reveal in Explorer';
    return saved ? 'Saved Executable' : 'Save Executable to Downloads';
  };

  return (
    <section className="mt-6 app-surface border overflow-hidden">
      {/* Header & Step Progress */}
      <div className="app-card-pad">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-[var(--ink)]">
              {isBuilding
                ? 'Building Desktop Application'
                : buildError
                  ? 'Build Failed'
                  : hasArtifacts
                    ? primaryArtifact
                      ? `Compiled ${primaryArtifact.fileName}`
                      : `${result?.artifacts.length} Desktop Executables Ready`
                    : result?.compileError
                      ? 'Compilation Interrupted — Source Bundle Saved'
                      : 'Target Requires Native Host OS'}
            </h2>
            <p className="text-xs text-[var(--ink-muted)] mt-0.5 tabular-nums">
              {result
                ? hasArtifacts
                  ? primaryArtifact
                    ? `${primaryArtifact.extension.toUpperCase()} executable · ${formatBytes(primaryArtifact.sizeBytes)} · ${(result.durationMs / 1000).toFixed(2)}s`
                    : `${result.artifacts.length} compiled executables · ${(result.durationMs / 1000).toFixed(2)}s`
                  : `Project bundle prepared in ${(result.durationMs / 1000).toFixed(2)}s`
                : isBuilding
                  ? runtime === 'tauri'
                    ? 'Configuring Tauri project and compiling native Rust bundle'
                    : 'Installing project packages and running desktop bundler'
                  : buildError || 'Inspect build steps and logs below'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {result && (
              <>
                <button
                  type="button"
                  onClick={() => setInspectOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-[var(--ink-secondary)] bg-[var(--surface)] border border-[var(--border-strong)] app-control hover:bg-[var(--surface-muted)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <FolderOpen className="w-4 h-4" />
                  Reveal Contents
                </button>
                {primaryArtifact ? (
                  canSaveArtifactLocally(primaryArtifact.targetId) && result ? (
                    <>
                      <button
                        type="button"
                        disabled={savingArtifactId === primaryArtifact.id}
                        onClick={() => handleSaveToMacDownloads(result.buildId, primaryArtifact.id)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium app-btn-primary transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                      >
                        {savingArtifactId === primaryArtifact.id ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <FolderOpen className="w-4 h-4" />
                        )}
                        {getLocalSaveLabel(Boolean(savedPaths[primaryArtifact.id]))}
                      </button>
                      <a
                        href={primaryArtifact.downloadUrl}
                        download={primaryArtifact.fileName}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-[var(--ink-secondary)] bg-[var(--surface)] border border-[var(--border-strong)] app-control hover:bg-[var(--surface-muted)] transition-colors whitespace-nowrap shrink-0"
                      >
                        <Download className="w-4 h-4" />
                        Browser Download
                      </a>
                    </>
                  ) : (
                    <a
                      href={primaryArtifact.downloadUrl}
                      download={primaryArtifact.fileName}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium app-btn-primary transition-colors whitespace-nowrap shrink-0"
                    >
                      <Download className="w-4 h-4" />
                      Download {primaryArtifact.extension}
                    </a>
                  )
                ) : (
                  <a
                    href={result.bundleDownloadUrl}
                    download={result.bundleFileName}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-[var(--ink)] bg-[var(--surface)] border border-[var(--border-strong)] app-control hover:bg-[var(--surface-muted)] transition-colors whitespace-nowrap shrink-0"
                  >
                    <Download className="w-4 h-4" />
                    Source Bundle (.zip)
                  </a>
                )}
              </>
            )}
            {!isBuilding && (result || buildError) && (
              <button
                type="button"
                onClick={onReset}
                className="px-3 py-2 text-sm font-medium text-[var(--ink-muted)] hover:text-[var(--ink)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {/* Batch Executables Grid (only when multiple outputs) */}
        {result && result.artifacts.length > 1 && (
          <div className="mt-5 pt-4 border-t border-[var(--divider)] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-[var(--ink)]">
                Compiled Desktop Outputs ({result.artifacts.length})
              </span>
              <a
                href={result.bundleDownloadUrl}
                download={result.bundleFileName}
                className="text-[var(--ink-muted)] hover:text-[var(--ink)] underline underline-offset-2 whitespace-nowrap"
              >
                Also download source bundle (.zip)
              </a>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {result.artifacts.map((artifact) => (
                <div
                  key={artifact.id}
                  className="px-3.5 py-2.5 border border-[var(--accent-border)] bg-[var(--accent-soft)] app-control flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-mono font-medium text-[var(--ink)] truncate">
                      {artifact.fileName}
                    </div>
                    <div className="text-[11px] text-[var(--ink-muted)] font-mono tabular-nums mt-0.5">
                      {artifact.targetId} · {formatBytes(artifact.sizeBytes)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {canSaveArtifactLocally(artifact.targetId) && (
                      <button
                        type="button"
                        disabled={savingArtifactId === artifact.id}
                        onClick={() => handleSaveToMacDownloads(result.buildId, artifact.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[var(--ink)] bg-[var(--surface)] border border-[var(--border-strong)] app-control hover:bg-[var(--surface-muted)] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                      >
                        {savingArtifactId === artifact.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <FolderOpen className="w-3.5 h-3.5" />
                        )}
                        {savingArtifactId === artifact.id
                          ? 'Saving...'
                          : savedPaths[artifact.id]
                            ? 'Saved'
                            : 'Save Local'}
                      </button>
                    )}
                    <a
                      href={artifact.downloadUrl}
                      download={artifact.fileName}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium app-btn-primary whitespace-nowrap shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" />
                      {artifact.extension}
                    </a>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Platform Notes & Source Bundle Link */}
        {result && result.artifacts.length > 0 && (
          <div className="mt-5 pt-4 border-t border-[var(--divider)] space-y-2.5">
            {result.artifacts.length === 1 && primaryArtifact && (
              <div className="flex items-center justify-end text-xs">
                <a
                  href={result.bundleDownloadUrl}
                  download={result.bundleFileName}
                  className="text-[var(--ink-muted)] hover:text-[var(--ink)] underline underline-offset-2 whitespace-nowrap"
                >
                  Also download source bundle (.zip)
                </a>
              </div>
            )}
            {saveError && (
              <p className="text-xs text-[#B91C1C] dark:text-[#FCA5A5]">{saveError}</p>
            )}
            {macDmgArtifact && (
              <div className="p-3 app-control bg-[var(--surface-subtle)] border border-[var(--border-color)] text-xs text-[var(--ink-secondary)] leading-relaxed">
                <strong className="font-medium text-[var(--ink)]">macOS Gatekeeper note:</strong>{' '}
                {canSaveArtifactLocally('mac-dmg')
                  ? 'Use “Save & Reveal in Finder” to copy the .dmg directly to ~/Downloads without Chrome’s quarantine flag. If you use Browser Download and macOS blocks an ad-hoc signed build, clear quarantine with: '
                  : 'Unsigned / ad-hoc signed macOS builds downloaded in a browser receive a quarantine flag. Clear it in Terminal with: '}
                <code className="font-mono text-[var(--ink)] bg-[var(--surface-muted)] px-1.5 py-0.5 rounded select-all">
                  xattr -cr ~/Downloads/{macDmgArtifact.fileName}
                </code>
              </div>
            )}
            {linuxAppImageArtifact && (
              <div className="p-3 app-control bg-[var(--surface-subtle)] border border-[var(--border-color)] text-xs text-[var(--ink-secondary)] leading-relaxed">
                <strong className="font-medium text-[var(--ink)]">Linux executable note:</strong>{' '}
                {canSaveArtifactLocally('linux-appimage')
                  ? 'Use “Save Executable to Downloads” to save with +x permissions set. If downloaded via browser (which strips execute bits), run: '
                  : 'Browser-downloaded .AppImage files strip execute permissions. Enable launching with: '}
                <code className="font-mono text-[var(--ink)] bg-[var(--surface-muted)] px-1.5 py-0.5 rounded select-all">
                  chmod +x ~/Downloads/{linuxAppImageArtifact.fileName}
                </code>
              </div>
            )}
            {winExeArtifact && (
              <div className="p-3 app-control bg-[var(--surface-subtle)] border border-[var(--border-color)] text-xs text-[var(--ink-secondary)] leading-relaxed">
                <strong className="font-medium text-[var(--ink)]">Windows SmartScreen note:</strong>{' '}
                {canSaveArtifactLocally(winExeArtifact.targetId)
                  ? 'Use “Save & Reveal in Explorer” to save directly to Downloads without Chrome’s Mark-of-the-Web tag. If SmartScreen flags a browser download, unblock it in PowerShell with: '
                  : 'Unsigned .exe files downloaded in a browser receive a Mark-of-the-Web tag. Unblock in PowerShell with: '}
                <code className="font-mono text-[var(--ink)] bg-[var(--surface-muted)] px-1.5 py-0.5 rounded select-all">
                  Unblock-File &quot;$env:USERPROFILE\Downloads\{winExeArtifact.fileName}&quot;
                </code>
              </div>
            )}
          </div>
        )}

        {/* Native Host Limitation / Skipped Targets Guidance */}
        {result && (hasSkipped || result.compileError) && (
          <div className="mt-4 p-3.5 app-control bg-[#FFFBEB] dark:bg-[#451A03]/35 border border-[#FDE68A] dark:border-[#92400E] text-xs text-[#92400E] dark:text-[#FCD34D] space-y-1.5">
            {result.compileError && (
              <div className="flex items-start gap-2 font-medium">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>Native build error: {result.compileError}</span>
              </div>
            )}
            {result.skippedTargets.map((item) => (
              <div key={item.targetId} className="flex items-start gap-2">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>
                  <strong className="font-medium">{item.label}:</strong> {item.reason}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Stepper */}
        <ol className="mt-6 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
          {steps.map((step, index) => {
            const isDone = step.state === 'done';
            const isActive = step.state === 'active';
            const isError = step.state === 'error';

            return (
              <li
                key={step.id}
                className={`p-3 app-control border transition-colors ${
                  isDone
                    ? 'border-[#BBF7D0] dark:border-[#166534] bg-[#F0FDF4] dark:bg-[#052E16]/45'
                    : isActive
                      ? 'border-[var(--accent-border)] bg-[var(--accent-soft)]'
                      : isError
                        ? 'border-[#FECACA] dark:border-[#7F1D1D] bg-[#FEF2F2] dark:bg-[#450A0A]/45'
                        : 'border-[var(--border-color)] bg-[var(--surface-subtle)]'
                }`}
              >
                <div className="flex items-center gap-2">
                  <span
                    className={`w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-medium shrink-0 tabular-nums ${
                      isDone
                        ? 'bg-[#15803D] text-white'
                        : isActive
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                          : isError
                            ? 'bg-[#B91C1C] text-white'
                            : 'bg-[var(--surface-muted)] text-[var(--ink-secondary)]'
                    }`}
                  >
                    {isDone ? (
                      <Check className="w-3 h-3" strokeWidth={2.5} />
                    ) : isActive ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : isError ? (
                      <AlertCircle className="w-3 h-3" />
                    ) : (
                      index + 1
                    )}
                  </span>
                  <span className="text-xs font-medium text-[var(--ink)] truncate">
                    {step.label}
                  </span>
                </div>
                {step.detail && (
                  <p className="mt-1.5 text-[11px] text-[var(--ink-muted)] truncate">
                    {step.detail}
                  </p>
                )}
              </li>
            );
          })}
        </ol>

        {/* Next-step compile command if cross-host targets skipped */}
        {result && (!hasArtifacts || hasSkipped) && (
          <div className="mt-5 pt-4 border-t border-[var(--divider)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0 flex-1 w-full">
              <div className="text-xs text-[var(--ink-muted)] mb-1">
                To build skipped targets on their native OS after downloading the source bundle, run <code className="font-mono text-[var(--ink)]">./build-desktop.sh</code> or:
              </div>
              <code className="block text-xs font-mono text-[var(--ink)] bg-[var(--surface-muted)] px-3 py-2 app-control overflow-x-auto whitespace-nowrap">
                {result.compileCommand}
              </code>
            </div>
            <button
              type="button"
              onClick={() => handleCopyCommand(result.compileCommand)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[var(--ink-secondary)] border border-[var(--border-strong)] app-control hover:bg-[var(--surface-muted)] transition-colors shrink-0 self-start sm:self-end cursor-pointer whitespace-nowrap"
            >
              {copiedCmd ? (
                <Check className="w-3.5 h-3.5 text-[#15803D] dark:text-[#4ADE80]" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              {copiedCmd ? 'Copied' : 'Copy Command'}
            </button>
          </div>
        )}

        {buildError && (
          <div className="mt-4 p-3.5 app-control bg-[#FEF2F2] dark:bg-[#450A0A]/45 border border-[#FECACA] dark:border-[#7F1D1D] text-sm text-[#B91C1C] dark:text-[#FCA5A5] flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{buildError}</span>
          </div>
        )}
      </div>

      {/* Collapsible Live Terminal Log Drawer */}
      <div className="border-t border-[var(--border-color)]">
        <button
          type="button"
          onClick={() => setLogsExpanded((prev) => !prev)}
          className="w-full px-6 py-3 flex items-center justify-between text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-2">
            <Terminal className="w-3.5 h-3.5" />
            Build Output Log
            <span className="text-[var(--ink-muted)] font-mono tabular-nums">
              {logs.length} line{logs.length === 1 ? '' : 's'}
            </span>
          </span>
          {logsExpanded ? (
            <ChevronUp className="w-4 h-4" />
          ) : (
            <ChevronDown className="w-4 h-4" />
          )}
        </button>

        {logsExpanded && (
          <div className="bg-[#0B1220] text-[#E2E8F0] px-6 py-4 font-mono text-xs leading-relaxed max-h-60 overflow-y-auto studio-scroll">
            {logs.length === 0 ? (
              <div className="text-[#64748B]">Waiting for build stream...</div>
            ) : (
              logs.map((line) => (
                <div key={line.id} className="flex gap-3 py-0.5">
                  <span className="text-[#64748B] shrink-0 tabular-nums select-none">
                    {line.timestamp}
                  </span>
                  <span
                    className={`break-words ${
                      line.level === 'command'
                        ? 'text-[#93C5FD]'
                        : line.level === 'success'
                          ? 'text-[#86EFAC]'
                          : line.level === 'warn'
                            ? 'text-[#FCD34D]'
                            : line.level === 'error'
                              ? 'text-[#FCA5A5]'
                              : 'text-[#E2E8F0]'
                    }`}
                  >
                    {line.message}
                  </span>
                </div>
              ))
            )}
            <div ref={logEndRef} />
          </div>
        )}
      </div>

      {/* Generated Contents Modal */}
      {inspectOpen && result && (
        <div
          className="fixed inset-0 z-50 bg-[#020617]/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Generated Bundle Contents"
        >
          <div className="app-surface border max-w-2xl w-full max-h-[80vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-[var(--border-color)] flex items-center justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-[var(--ink)]">
                  {result.bundleFileName}
                </h3>
                <p className="text-xs text-[var(--ink-muted)] mt-0.5 tabular-nums">
                  {result.generatedFiles.length} generated/patched assets · {formatBytes(result.bundleSizeBytes)} source archive
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectOpen(false)}
                aria-label="Close contents preview"
                className="p-2 text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-muted)] app-control transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="divide-y divide-[var(--divider)] overflow-y-auto studio-scroll flex-1">
              {result.generatedFiles.map((file) => (
                <div
                  key={file.path}
                  className="px-6 py-2.5 flex items-center justify-between gap-4 text-xs hover:bg-[var(--surface-subtle)]"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {file.kind === 'icon' ? (
                      <ImageIcon className="w-4 h-4 text-[var(--ink-muted)] shrink-0" />
                    ) : (
                      <FileCode2 className="w-4 h-4 text-[var(--ink-muted)] shrink-0" />
                    )}
                    <span className="font-mono text-[var(--ink)] truncate">
                      {file.path}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 shrink-0 text-[var(--ink-muted)] font-mono tabular-nums">
                    {file.executable && <span>chmod 755</span>}
                    <span>{formatBytes(file.sizeBytes)}</span>
                  </div>
                </div>
              ))}
            </div>

            <div className="px-6 py-4 border-t border-[var(--border-color)] bg-[var(--surface-subtle)] flex flex-wrap items-center justify-between gap-4">
              <span className="text-xs text-[var(--ink-muted)] min-w-0 flex-1">
                Includes source files, icons ({result.iconSizesGenerated.join(', ')}), and build scripts.
              </span>
              <a
                href={primaryArtifact ? primaryArtifact.downloadUrl : result.bundleDownloadUrl}
                download={primaryArtifact ? primaryArtifact.fileName : result.bundleFileName}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium app-btn-primary transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-4 h-4" />
                {primaryArtifact ? `Download ${primaryArtifact.extension}` : 'Download Source ZIP'}
              </a>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
