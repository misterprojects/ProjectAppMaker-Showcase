import {
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Download,
  Cpu,
} from 'lucide-react';
import type {
  BootstrapActionItem,
  EnvironmentReport,
} from '../shared/types';

interface ToolchainViewProps {
  environment: EnvironmentReport;
  bootstrapActions: BootstrapActionItem[];
  bootstrapSummary: string | null;
  bootstrapping: boolean;
  onRunBootstrap: () => void;
}

export function ToolchainView({
  environment,
  bootstrapActions,
  bootstrapSummary,
  bootstrapping,
  onRunBootstrap,
}: ToolchainViewProps) {
  const { hardware } = environment;

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--ink)]">
            Hardware &amp; Toolchain Environment
          </h1>
          <p className="text-sm text-[var(--ink-muted)] mt-1">
            Detected host hardware, compatible binary target selection, and automatic dependency updater.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onRunBootstrap}
            disabled={bootstrapping}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium app-btn-primary disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            {bootstrapping ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            {bootstrapping ? 'Updating Toolchain...' : 'Verify & Update Binaries'}
          </button>
        </div>
      </div>

      {bootstrapSummary && (
        <div className="px-4 py-3 app-control border text-sm flex items-center gap-2.5 bg-[#F0FDF4] dark:bg-[#052E16]/45 border-[#BBF7D0] dark:border-[#166534] text-[#15803D] dark:text-[#4ADE80]">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{bootstrapSummary}</span>
        </div>
      )}

      {/* Hardware Profile Card */}
      <div className="app-surface app-card-pad border">
        <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ink)] mb-3.5">
          <Cpu className="w-4 h-4 text-[var(--accent)]" />
          <span>Detected Hardware Profile</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 text-xs">
          <div className="min-w-0">
            <div className="text-[var(--ink-muted)]">Processor</div>
            <div
              className="text-sm font-medium text-[var(--ink)] mt-0.5 truncate"
              title={hardware.cpuModel}
            >
              {hardware.cpuModel}
            </div>
            <div className="text-[var(--ink-muted)] font-mono tabular-nums mt-0.5">
              {hardware.cpuCores} logical core{hardware.cpuCores === 1 ? '' : 's'}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[var(--ink-muted)]">Memory</div>
            <div className="text-sm font-medium text-[var(--ink)] font-mono tabular-nums mt-0.5">
              {hardware.totalMemoryGb} GB total
            </div>
            <div className="text-[var(--ink-muted)] font-mono tabular-nums mt-0.5">
              {hardware.freeMemoryGb} GB free
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[var(--ink-muted)]">Operating System</div>
            <div className="text-sm font-medium text-[var(--ink)] font-mono mt-0.5">
              {hardware.platform} / {hardware.arch}
            </div>
            <div
              className="text-[var(--ink-muted)] font-mono truncate mt-0.5"
              title={hardware.osRelease}
            >
              kernel {hardware.osRelease}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[var(--ink-muted)]">Compatible Target</div>
            <div className="text-sm font-medium text-[var(--ink)] font-mono mt-0.5">
              {hardware.nodeTargetTuple}
            </div>
            <div className="text-[var(--ink-muted)] font-mono tabular-nums mt-0.5">
              AppImage: {hardware.appImageArch}
              {hardware.freeDiskGb !== null ? ` · ${hardware.freeDiskGb} GB disk` : ''}
            </div>
          </div>
        </div>
        <p className="mt-4 pt-3.5 border-t border-[var(--divider)] text-xs text-[var(--ink-secondary)]">
          {hardware.compatibilityNote}
        </p>
      </div>

      {/* Environment Summary Grid */}
      <div className="app-surface border overflow-hidden divide-y sm:divide-y-0 sm:divide-x divide-[var(--border-color)] grid grid-cols-1 sm:grid-cols-3">
        <div className="app-card-pad min-w-0">
          <div className="text-xs text-[var(--ink-muted)]">Container Detection</div>
          <div className="text-sm font-semibold text-[var(--ink)] mt-1">
            {environment.isContainer ? 'Containerized' : 'Native Host'}
          </div>
          <div className="text-xs text-[var(--ink-muted)] mt-1 truncate">
            {environment.containerReason || 'Direct OS execution'}
          </div>
        </div>
        <div className="app-card-pad min-w-0">
          <div className="text-xs text-[var(--ink-muted)]">FUSE / Sandbox Mode</div>
          <div className="text-sm font-semibold text-[var(--ink)] mt-1">
            {environment.fuseAvailable ? 'FUSE Available' : 'Extract & Run'}
          </div>
          <div className="text-xs text-[var(--ink-muted)] font-mono mt-1 truncate">
            {environment.recommendedElectronFlags.join(' ') || 'Standard sandbox'}
          </div>
        </div>
        <div className="app-card-pad min-w-0">
          <div className="text-xs text-[var(--ink-muted)]">Isolated Toolchain Path</div>
          <div className="text-sm font-semibold text-[var(--ink)] mt-1">
            {environment.portableMode ? 'Portable Data Folder' : 'App-Local Data Dir'}
          </div>
          <div
            className="text-xs text-[var(--ink-muted)] font-mono mt-1 truncate"
            title={environment.toolchainDir}
          >
            {environment.toolchainDir}
          </div>
        </div>
      </div>

      {/* Last Startup Bootstrap Actions */}
      {bootstrapActions.length > 0 && (
        <div className="app-surface border overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[var(--border-color)] flex items-center justify-between gap-4">
            <h2 className="text-sm font-semibold text-[var(--ink)]">
              Last Launch Bootstrap Result
            </h2>
            {environment.lastBootstrapAt && (
              <span className="text-xs text-[var(--ink-muted)] font-mono tabular-nums">
                {new Date(environment.lastBootstrapAt).toLocaleTimeString()}
              </span>
            )}
          </div>
          <div className="divide-y divide-[var(--divider)]">
            {bootstrapActions.map((item) => (
              <div
                key={item.id}
                className="px-5 py-3 flex items-start justify-between gap-4 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-medium text-[var(--ink)]">{item.name}</div>
                  <div className="text-[var(--ink-muted)] mt-0.5">{item.detail}</div>
                </div>
                <span className="font-mono text-[var(--ink-secondary)] whitespace-nowrap shrink-0 tabular-nums">
                  {item.installedVersion ? `${item.installedVersion} → ` : ''}
                  {item.targetVersion}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Binaries Table */}
      <div className="app-surface border overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--border-color)]">
          <h2 className="text-sm font-semibold text-[var(--ink)]">
            Toolchain Binary Matrix
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-[var(--border-color)] bg-[var(--surface-subtle)] text-xs font-medium text-[var(--ink-muted)]">
                <th className="px-5 py-3">Component</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3 text-right">Installed</th>
                <th className="px-5 py-3 text-right">Target LTS</th>
                <th className="px-5 py-3">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--divider)]">
              {environment.binaries.map((bin) => (
                <tr key={bin.id} className="hover:bg-[var(--surface-subtle)]">
                  <td className="px-5 py-3.5 font-medium text-[var(--ink)] whitespace-nowrap">
                    {bin.name}
                  </td>
                  <td className="px-5 py-3.5 whitespace-nowrap">
                    {bin.status === 'ready' ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#15803D] dark:text-[#4ADE80]">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Ready
                      </span>
                    ) : bin.status === 'missing' ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B91C1C] dark:text-[#FCA5A5]">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        Missing
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B45309] dark:text-[#FBBF24]">
                        Auto-provisioned
                      </span>
                    )}
                  </td>
                  <td className="px-5 py-3.5 text-right font-mono text-xs text-[var(--ink-secondary)] tabular-nums whitespace-nowrap">
                    {bin.version || '—'}
                  </td>
                  <td className="px-5 py-3.5 text-right font-mono text-xs text-[var(--ink-muted)] tabular-nums whitespace-nowrap">
                    {bin.latestVersion}
                  </td>
                  <td className="px-5 py-3.5 text-xs text-[var(--ink-muted)] max-w-md">
                    {bin.note}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {Object.keys(environment.recommendedEnv).length > 0 && (
        <div className="app-surface app-card-pad border">
          <h2 className="text-sm font-semibold text-[var(--ink)]">
            Applied Container Environment Variables
          </h2>
          <p className="text-xs text-[var(--ink-muted)] mt-1">
            Automatically injected into child build processes and packaged AppImage scripts when running without privileged FUSE mounts.
          </p>
          <div className="mt-3 font-mono text-xs text-[var(--ink)] bg-[var(--surface-muted)] app-control px-4 py-3 space-y-1">
            {Object.entries(environment.recommendedEnv).map(([k, v]) => (
              <div key={k}>
                {k}={v}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
