import { Check, AlertCircle, RefreshCw, ArrowRight, Cpu, Download, Loader2 } from 'lucide-react';
import { AppLogo } from './AppLogo';
import type {
  BootstrapActionItem,
  EnvironmentReport,
} from '../shared/types';

interface StartupSplashProps {
  environment: EnvironmentReport | null;
  progress: number;
  stageLabel: string;
  stageDetail: string;
  actions: BootstrapActionItem[];
  summary: string | null;
  offline: boolean;
  error: string | null;
  isComplete: boolean;
  onRetry: () => void;
  onEnterWorkspace: () => void;
}

const ACTION_LABEL: Record<BootstrapActionItem['action'], string> = {
  current: 'Up to date',
  downloaded: 'Downloaded',
  updated: 'Updated',
  'offline-fallback': 'Offline cache',
  skipped: 'Local fallback',
};

const ACTION_COLOR: Record<BootstrapActionItem['action'], string> = {
  current: 'text-[#15803D] dark:text-[#4ADE80]',
  downloaded: 'text-[var(--accent)]',
  updated: 'text-[var(--accent)]',
  'offline-fallback': 'text-[#B45309] dark:text-[#FBBF24]',
  skipped: 'text-[var(--ink-muted)]',
};

export function StartupSplash({
  environment,
  progress,
  stageLabel,
  stageDetail,
  actions,
  summary,
  offline,
  error,
  isComplete,
  onRetry,
  onEnterWorkspace,
}: StartupSplashProps) {
  return (
    <div className="min-h-screen bg-[var(--canvas)] flex items-center justify-center p-6">
      <div className="w-full max-w-[560px] app-surface border p-8">
        <div className="flex items-center gap-3.5">
          <AppLogo className="w-10 h-10 shrink-0" />
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-[var(--ink)]">
              ProjectAppmaker
            </h1>
            <p className="text-sm text-[var(--ink-muted)] mt-0.5">
              Hardware check &amp; automatic binary bootstrapper
            </p>
          </div>
        </div>

        {/* Progress Bar */}
        <div className="mt-7">
          <div className="flex items-center justify-between gap-3 text-xs text-[var(--ink-secondary)] mb-2">
            <span className="inline-flex items-center gap-2 font-medium text-[var(--ink)] min-w-0 flex-1 truncate">
              {!isComplete && !error && (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)] shrink-0" />
              )}
              <span className="truncate">{error ? 'Verification interrupted' : stageLabel}</span>
            </span>
            <span className="font-mono tabular-nums shrink-0">{progress}%</span>
          </div>
          <div className="h-1.5 w-full bg-[var(--surface-muted)] rounded-full overflow-hidden">
            <div
              className="h-full bg-[var(--accent)] transition-all duration-300 ease-out"
              style={{ width: `${error ? 0 : progress}%` }}
            />
          </div>
          <p className="text-xs text-[var(--ink-muted)] font-mono mt-2 truncate">
            {summary || stageDetail}
          </p>
        </div>

        {/* Detected Hardware Strip */}
        {environment?.hardware && (
          <div className="mt-5 pt-4 border-t border-[var(--divider)] flex items-start gap-2.5 text-xs text-[var(--ink-secondary)]">
            <Cpu className="w-4 h-4 text-[var(--ink-muted)] shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="font-medium text-[var(--ink)] truncate">
                {environment.hardware.cpuModel}
              </div>
              <div className="font-mono text-[var(--ink-muted)] tabular-nums mt-0.5">
                {environment.hardware.cpuCores} cores · {environment.hardware.totalMemoryGb} GB RAM
                {environment.hardware.freeDiskGb !== null
                  ? ` · ${environment.hardware.freeDiskGb} GB free`
                  : ''}
                {` · ${environment.hardware.nodeTargetTuple}`}
              </div>
            </div>
          </div>
        )}

        {/* Live Binary / Dependency Actions */}
        {error ? (
          <div className="mt-6 border border-[#FECACA] dark:border-[#7F1D1D] bg-[#FEF2F2] dark:bg-[#450A0A]/40 app-control p-4">
            <div className="flex items-start gap-2.5 text-[#B91C1C] dark:text-[#FCA5A5] text-sm font-medium">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={onRetry}
              className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium app-btn-primary transition-colors cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              Retry Check
            </button>
          </div>
        ) : (
          actions.length > 0 && (
            <div className="mt-5 divide-y divide-[var(--divider)] border-t border-[var(--divider)]">
              {actions.map((item) => (
                <div key={item.id} className="py-3 flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div
                      className={`mt-0.5 w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
                        item.action === 'current'
                          ? 'bg-[#15803D] text-white'
                          : item.action === 'downloaded' || item.action === 'updated'
                            ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                            : 'bg-[var(--surface-muted)] text-[var(--ink-secondary)]'
                      }`}
                    >
                      {item.action === 'downloaded' || item.action === 'updated' ? (
                        <Download className="w-3 h-3" strokeWidth={2.5} />
                      ) : (
                        <Check className="w-3 h-3" strokeWidth={2.5} />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-[var(--ink)] truncate">
                        {item.name}
                      </div>
                      <div className="text-xs text-[var(--ink-muted)] mt-0.5 leading-snug break-words">
                        {item.detail}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`text-xs font-medium whitespace-nowrap shrink-0 mt-0.5 ${
                      ACTION_COLOR[item.action]
                    }`}
                  >
                    {ACTION_LABEL[item.action]}
                  </span>
                </div>
              ))}
            </div>
          )
        )}

        {isComplete && !error && (
          <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-[var(--ink-muted)]">
              {offline
                ? 'Offline mode active — cached runtime verified.'
                : 'Ready to package projects.'}
            </span>
            <button
              type="button"
              onClick={onEnterWorkspace}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium app-btn-primary transition-colors cursor-pointer whitespace-nowrap"
            >
              Enter Workspace
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
