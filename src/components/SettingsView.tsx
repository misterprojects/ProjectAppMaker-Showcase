import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Loader2,
  Monitor,
  Moon,
  RefreshCw,
  RotateCcw,
  Save,
  Sun,
} from 'lucide-react';
import {
  ACCENT_PRESETS,
  DEFAULT_APPEARANCE,
  type AppearanceSettings,
  type ColorMode,
  type DensityMode,
  type RadiusMode,
} from '../shared/theme';
import type { AppSettingsState } from '../shared/types';

interface SettingsViewProps {
  appearance: AppearanceSettings;
  isDark: boolean;
  onChangeAppearance: (next: AppearanceSettings) => void;
}

const PORT_PRESETS = [3000, 4000, 5173, 8080];

export function SettingsView({
  appearance,
  isDark,
  onChangeAppearance,
}: SettingsViewProps) {
  const [serverSettings, setServerSettings] = useState<AppSettingsState | null>(null);
  const [portInput, setPortInput] = useState('3000');
  const [loadingPort, setLoadingPort] = useState(true);
  const [savingPort, setSavingPort] = useState(false);
  const [portError, setPortError] = useState<string | null>(null);
  const [portNotice, setPortNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/settings')
      .then(async (res) => {
        if (!res.ok) throw new Error('Unable to load server settings.');
        return (await res.json()) as AppSettingsState;
      })
      .then((data) => {
        if (!active) return;
        setServerSettings(data);
        setPortInput(String(data.port));
        setLoadingPort(false);
      })
      .catch((err) => {
        if (!active) return;
        setPortError(err instanceof Error ? err.message : 'Could not load settings.');
        setLoadingPort(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const isDefaultAppearance =
    appearance.colorMode === DEFAULT_APPEARANCE.colorMode &&
    appearance.accentTheme === DEFAULT_APPEARANCE.accentTheme &&
    appearance.density === DEFAULT_APPEARANCE.density &&
    appearance.radius === DEFAULT_APPEARANCE.radius;

  const updateAppearance = (patch: Partial<AppearanceSettings>) => {
    onChangeAppearance({ ...appearance, ...patch });
  };

  const persistPort = async (targetPort: number) => {
    setPortError(null);
    setPortNotice(null);

    if (!Number.isInteger(targetPort) || targetPort < 1024 || targetPort > 65535) {
      setPortError('Enter a whole port number between 1024 and 65535.');
      return;
    }

    setSavingPort(true);
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ port: targetPort }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to save server port.');
      }
      const next = data as AppSettingsState;
      setServerSettings(next);
      setPortInput(String(next.port));
      if (next.port === next.activePort) {
        setPortNotice(`Saved port ${next.port}. Already running on this port.`);
      } else if (next.portLockedByEnv) {
        setPortNotice(
          `Saved port ${next.port} for local ./start.sh runs (this preview host keeps port ${next.activePort} active).`
        );
      } else if (next.electronManaged) {
        setPortNotice(
          `Saved startup port ${next.port}. Quit and reopen the app to switch from port ${next.activePort}.`
        );
      } else {
        setPortNotice(
          `Saved startup port ${next.port}. Restart ./start.sh to switch from port ${next.activePort}.`
        );
      }
    } catch (err) {
      setPortError(err instanceof Error ? err.message : 'Could not update port.');
    } finally {
      setSavingPort(false);
    }
  };

  const handlePortSubmit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = Number(portInput.trim());
    persistPort(parsed);
  };

  const parsedDraftPort = Number(portInput.trim());
  const hasUnsavedPortChange =
    serverSettings !== null &&
    Number.isInteger(parsedDraftPort) &&
    parsedDraftPort !== serverSettings.port;

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-[var(--ink)]">
            Settings
          </h1>
          <p className="text-sm text-[var(--ink-muted)] mt-1">
            Configure local server launch port and customize workspace appearance.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[var(--ink-secondary)] bg-[var(--surface)] border border-[var(--border-strong)] app-control hover:bg-[var(--surface-muted)] transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Restart Application
          </button>
          <button
            type="button"
            disabled={isDefaultAppearance}
            onClick={() => onChangeAppearance(DEFAULT_APPEARANCE)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[var(--ink-secondary)] bg-[var(--surface)] border border-[var(--border-strong)] app-control hover:bg-[var(--surface-muted)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset Theme Defaults
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Main Settings Column */}
        <div className="lg:col-span-8 space-y-6 min-w-0">
          {/* 1. Server Port Configuration */}
          <div className="app-surface app-card-pad border">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-[var(--ink)]">
                  1. Server Launch Port
                </h2>
                <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                  Choose the TCP port used when launching locally with <span className="font-mono">./start.sh</span> or <span className="font-mono">server.ts</span>.
                </p>
              </div>
              {serverSettings && (
                <div className="text-xs font-mono text-[var(--ink-muted)] tabular-nums whitespace-nowrap shrink-0">
                  Active: {serverSettings.activePort} · Saved: {serverSettings.port}
                </div>
              )}
            </div>

            {loadingPort ? (
              <div className="mt-4 flex items-center gap-2 text-xs text-[var(--ink-muted)]">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Loading port configuration...
              </div>
            ) : (
              <form onSubmit={handlePortSubmit} className="mt-4 space-y-4">
                <div className="flex flex-wrap items-end gap-3">
                  <div className="w-full sm:w-44">
                    <label
                      htmlFor="server-port-input"
                      className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5"
                    >
                      Startup Port (1024–65535)
                    </label>
                    <input
                      id="server-port-input"
                      type="number"
                      min={1024}
                      max={65535}
                      step={1}
                      value={portInput}
                      onChange={(e) => {
                        setPortInput(e.target.value);
                        setPortError(null);
                      }}
                      className="w-full px-3 py-2 text-sm font-mono tabular-nums text-[var(--ink)] bg-[var(--surface)] border border-[var(--border-strong)] app-control focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/25 focus:border-[var(--accent)]"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="submit"
                      disabled={savingPort || (!hasUnsavedPortChange && !portError)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium app-btn-primary disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
                    >
                      {savingPort ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Save className="w-3.5 h-3.5" />
                      )}
                      {savingPort ? 'Saving...' : 'Save Port'}
                    </button>

                    <button
                      type="button"
                      disabled={savingPort || serverSettings?.port === 3000}
                      onClick={() => {
                        setPortInput('3000');
                        persistPort(3000);
                      }}
                      className="px-3.5 py-2 text-xs font-medium text-[var(--ink-secondary)] bg-[var(--surface)] border border-[var(--border-strong)] app-control hover:bg-[var(--surface-muted)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
                    >
                      Reset to 3000
                    </button>
                  </div>
                </div>

                {/* Quick Port Presets */}
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-[var(--ink-muted)] mr-1">Quick presets:</span>
                  {PORT_PRESETS.map((presetPort) => {
                    const isSelected = Number(portInput.trim()) === presetPort;
                    return (
                      <button
                        key={presetPort}
                        type="button"
                        onClick={() => {
                          setPortInput(String(presetPort));
                          setPortError(null);
                        }}
                        className={`px-2.5 py-1 text-xs font-mono tabular-nums border app-control transition-colors cursor-pointer whitespace-nowrap ${
                          isSelected
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--ink)] font-medium'
                            : 'border-[var(--border-color)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        {presetPort}
                      </button>
                    );
                  })}
                </div>

                {portError && (
                  <p className="text-xs text-[#B91C1C] dark:text-[#FCA5A5] flex items-start gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{portError}</span>
                  </p>
                )}

                {portNotice && (
                  <p className="text-xs text-[#15803D] dark:text-[#4ADE80] flex items-start gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{portNotice}</span>
                  </p>
                )}

                {serverSettings && (
                  <div className="pt-3 border-t border-[var(--divider)] space-y-1.5 text-xs text-[var(--ink-muted)]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>Launch URL after restart:</span>
                      <code className="font-mono text-[var(--ink)] bg-[var(--surface-muted)] px-2 py-0.5 app-control">
                        http://localhost:{serverSettings.port}
                      </code>
                    </div>
                    <div className="truncate font-mono text-[11px]" title={serverSettings.settingsPath}>
                      Config file: {serverSettings.settingsPath}
                    </div>
                  </div>
                )}
              </form>
            )}
          </div>

          {/* 2. Appearance & Theme */}
          <div className="app-surface app-card-pad border">
            <h2 className="text-sm font-semibold text-[var(--ink)]">2. Color Mode</h2>
            <p className="text-xs text-[var(--ink-muted)] mt-0.5">
              Choose Light, Dark, or follow your operating system preference.
            </p>
            <div className="mt-4 grid grid-cols-3 gap-3">
              {(
                [
                  { id: 'light', label: 'Light', icon: Sun },
                  { id: 'dark', label: 'Dark', icon: Moon },
                  { id: 'system', label: 'System', icon: Monitor },
                ] as { id: ColorMode; label: string; icon: typeof Sun }[]
              ).map(({ id, label, icon: Icon }) => {
                const active = appearance.colorMode === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => updateAppearance({ colorMode: id })}
                    className={`px-3 py-3 border app-control flex flex-col items-center gap-2 text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--ink)]'
                        : 'border-[var(--border-color)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="whitespace-nowrap">{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 20 Accent Themes Grid */}
          <div className="app-surface app-card-pad border">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-[var(--ink)]">Accent Theme</h2>
                <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                  Applies to primary actions, active navigation indicators, and focused controls.
                </p>
              </div>
              <span className="text-xs font-mono text-[var(--ink-muted)] tabular-nums whitespace-nowrap shrink-0">
                {ACCENT_PRESETS.length} presets
              </span>
            </div>

            <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {ACCENT_PRESETS.map((preset) => {
                const active = appearance.accentTheme === preset.id;
                const swatch = isDark ? preset.swatchDark : preset.swatchLight;
                const checkColor = isDark ? preset.fgDark : '#FFFFFF';
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => updateAppearance({ accentTheme: preset.id })}
                    className={`px-3.5 py-2.5 border app-control flex items-start gap-3 text-left transition-colors cursor-pointer min-w-0 ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-color)] bg-[var(--surface-subtle)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <span
                      className="mt-0.5 w-6 h-6 rounded-md shrink-0 flex items-center justify-center border border-black/10 dark:border-white/15"
                      style={{ backgroundColor: swatch }}
                    >
                      {active && (
                        <Check
                          className="w-3.5 h-3.5"
                          strokeWidth={2.75}
                          style={{ color: checkColor }}
                        />
                      )}
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-[var(--ink)] truncate">
                          {preset.name}
                        </span>
                        <span className="text-[11px] font-mono text-[var(--ink-muted)] tabular-nums shrink-0">
                          {swatch.toUpperCase()}
                        </span>
                      </div>
                      <div className="text-[11px] text-[var(--ink-muted)] mt-0.5 leading-snug">
                        {preset.description}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Density & Corner Style */}
          <div className="app-surface app-card-pad border grid grid-cols-1 sm:grid-cols-2 gap-6">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[var(--ink)]">Density</h2>
              <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                Adjust panel padding across the workspace.
              </p>
              <div
                className="mt-3 inline-flex flex-wrap items-center p-0.5 bg-[var(--surface-muted)] app-control"
                role="group"
                aria-label="Interface density"
              >
                {(
                  [
                    { id: 'comfortable', label: 'Comfortable' },
                    { id: 'compact', label: 'Compact' },
                  ] as { id: DensityMode; label: string }[]
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => updateAppearance({ density: opt.id })}
                    className={`px-3 py-1.5 text-xs font-medium app-control transition-colors cursor-pointer whitespace-nowrap ${
                      appearance.density === opt.id
                        ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs'
                        : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[var(--ink)]">Corner Style</h2>
              <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                Toggle between rounded or crisp corners.
              </p>
              <div
                className="mt-3 inline-flex flex-wrap items-center p-0.5 bg-[var(--surface-muted)] app-control"
                role="group"
                aria-label="Corner style"
              >
                {(
                  [
                    { id: 'rounded', label: 'Rounded' },
                    { id: 'crisp', label: 'Crisp' },
                  ] as { id: RadiusMode; label: string }[]
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => updateAppearance({ radius: opt.id })}
                    className={`px-3 py-1.5 text-xs font-medium app-control transition-colors cursor-pointer whitespace-nowrap ${
                      appearance.radius === opt.id
                        ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs'
                        : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Live Preview Column */}
        <aside className="lg:col-span-4 lg:sticky lg:top-24 app-surface app-card-pad border space-y-4 min-w-0">
          <div>
            <h2 className="text-sm font-semibold text-[var(--ink)]">Live Preview</h2>
            <p className="text-xs text-[var(--ink-muted)] mt-0.5">
              Preview how controls and surfaces look with your current theme settings.
            </p>
          </div>

          <div className="p-4 bg-[var(--surface-subtle)] border border-[var(--border-color)] app-control space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[var(--ink)]">
                Sample Target Card
              </span>
              <span className="text-xs font-mono text-[var(--ink-muted)] whitespace-nowrap">
                {ACCENT_PRESETS.find((p) => p.id === appearance.accentTheme)?.name || appearance.accentTheme} · {isDark ? 'dark' : 'light'}
              </span>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="theme-preview-input"
                className="block text-xs font-medium text-[var(--ink-secondary)]"
              >
                Target App Name
              </label>
              <input
                id="theme-preview-input"
                type="text"
                readOnly
                value="Prompt Notes Studio"
                className="w-full px-3 py-2 text-sm text-[var(--ink)] bg-[var(--surface)] border border-[var(--border-strong)] app-control focus:outline-none"
              />
            </div>

            <div className="px-3.5 py-2.5 border border-[var(--accent)] bg-[var(--accent-soft)] app-control flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-[var(--ink)] truncate">
                Linux .AppImage
              </span>
              <span className="w-4 h-4 rounded-full bg-[var(--accent)] flex items-center justify-center shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent-fg)]" />
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="px-3.5 py-2 text-xs font-medium app-btn-primary whitespace-nowrap">
                Build Desktop App
              </span>
              <span className="px-3.5 py-2 text-xs font-medium text-[var(--ink-secondary)] bg-[var(--surface)] border border-[var(--border-strong)] app-control whitespace-nowrap">
                Cancel
              </span>
            </div>
          </div>
        </aside>
      </div>
    </section>
  );
}
