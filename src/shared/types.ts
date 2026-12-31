export type HostPlatform = 'linux' | 'win32' | 'darwin';
export type HostArch = 'x64' | 'arm64' | string;

export type TargetId =
  | 'linux-appimage'
  | 'win-portable'
  | 'mac-dmg';

export type LinuxCategory =
  | 'Utility'
  | 'Development'
  | 'Productivity'
  | 'Graphics'
  | 'Network';

export type ProjectFramework = 'vite' | 'cra' | 'tauri' | 'static' | 'unknown';
export type DesktopRuntime = 'electron' | 'tauri';
export type TauriMajorVersion = 'v1' | 'v2';

export type ToolchainBinaryStatus = 'ready' | 'missing' | 'optional-missing';

export interface HardwareProfile {
  cpuModel: string;
  cpuCores: number;
  totalMemoryGb: number;
  freeMemoryGb: number;
  freeDiskGb: number | null;
  osRelease: string;
  platform: HostPlatform;
  arch: HostArch;
  nodeTargetTuple: string;
  appImageArch: string;
  compatibilityNote: string;
}

export interface ToolchainBinary {
  id: string;
  name: string;
  version: string | null;
  latestVersion: string;
  updateAvailable: boolean;
  status: ToolchainBinaryStatus;
  source: 'system' | 'app-local' | 'unavailable';
  path: string | null;
  note: string;
}

export interface TargetAvailability {
  id: TargetId;
  label: string;
  shortLabel: string;
  os: HostPlatform;
  extension: string;
  available: boolean;
  reason: string | null;
  nativeCompileSupported: boolean;
  nativeCompileNote: string | null;
  description: string;
}

export interface EnvironmentReport {
  checkedAt: string;
  platform: HostPlatform;
  arch: HostArch;
  hardware: HardwareProfile;
  nodeVersion: string;
  npmVersion: string | null;
  hostname: string;
  isContainer: boolean;
  containerReason: string | null;
  fuseAvailable: boolean;
  recommendedElectronFlags: string[];
  recommendedEnv: Record<string, string>;
  portableMode: boolean;
  toolchainDir: string;
  online: boolean;
  lastBootstrapAt: string | null;
  binaries: ToolchainBinary[];
  targets: TargetAvailability[];
  defaultTarget: TargetId;
}

export interface BootstrapActionItem {
  id: string;
  name: string;
  installedVersion: string | null;
  targetVersion: string;
  action: 'current' | 'downloaded' | 'updated' | 'offline-fallback' | 'skipped';
  detail: string;
}

export type BootstrapStreamEvent =
  | {
      type: 'progress';
      step: 'hardware' | 'versions' | 'download' | 'verify';
      label: string;
      detail: string;
      percent: number;
    }
  | {
      type: 'action';
      item: BootstrapActionItem;
    }
  | {
      type: 'complete';
      environment: EnvironmentReport;
      actions: BootstrapActionItem[];
      offline: boolean;
      summary: string;
    }
  | {
      type: 'error';
      message: string;
    };

export interface ProjectInspection {
  fileName: string;
  fileSizeBytes: number;
  unwrappedRootDir: string | null;
  totalFiles: number;
  totalUncompressedBytes: number;
  framework: ProjectFramework;
  frameworkLabel: string;
  outputDir: string;
  detectedName: string;
  sanitizedSlug: string;
  startupWmClass: string;
  packageVersion: string;
  hasPackageJson: boolean;
  hasIndexHtml: boolean;
  viteConfigFile: string | null;
  viteHasRelativeBase: boolean;
  serverEntryFile: string | null;
  runtime: DesktopRuntime;
  tauriVersion: TauriMajorVersion | null;
  tauriConfigFile: string | null;
  tauriCargoToml: string | null;
  keyFiles: string[];
  scripts: Record<string, string>;
  warnings: string[];
}

export interface BuildConfig {
  appName: string;
  appSlug: string;
  startupWmClass: string;
  appId: string;
  version: string;
  targets: TargetId[];
  linuxCategory: LinuxCategory;
  includeDesktopHelper: boolean;
  patchViteBase: boolean;
  runtime?: DesktopRuntime;
}

export type BuildStepId =
  | 'extract'
  | 'inspect'
  | 'inject'
  | 'icons'
  | 'package';

export type BuildStepState = 'pending' | 'active' | 'done' | 'error';

export interface BuildStepStatus {
  id: BuildStepId;
  label: string;
  state: BuildStepState;
  detail?: string;
}

export interface BuildLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'command' | 'success' | 'warn' | 'error';
  message: string;
}

export interface BuildResultFile {
  path: string;
  sizeBytes: number;
  executable?: boolean;
  kind: 'config' | 'electron' | 'icon' | 'helper' | 'script' | 'docker' | 'source';
}

export interface CompiledArtifact {
  id: string;
  targetId: TargetId;
  fileName: string;
  extension: string;
  sizeBytes: number;
  downloadUrl: string;
}

export interface SkippedCompileTarget {
  targetId: TargetId;
  label: string;
  reason: string;
}

export interface BuildSessionResult {
  buildId: string;
  appName: string;
  appSlug: string;
  targets: TargetId[];
  artifacts: CompiledArtifact[];
  skippedTargets: SkippedCompileTarget[];
  compileError: string | null;
  bundleFileName: string;
  bundleSizeBytes: number;
  bundleDownloadUrl: string;
  completedAt: string;
  durationMs: number;
  generatedFiles: BuildResultFile[];
  iconSizesGenerated: string[];
  hasLinuxHelper: boolean;
  compileCommand: string;
  runtime?: DesktopRuntime;
  tauriVersion?: TauriMajorVersion | null;
}

export interface DeliverableFile {
  path: string;
  language: string;
  description: string;
  category: 'electron' | 'config' | 'ui' | 'docker' | 'docs';
  content: string;
}

import type { AppearanceSettings } from './theme.ts';

export interface AppSettingsState {
  port: number;
  activePort: number;
  defaultPort: number;
  portLockedByEnv: boolean;
  electronManaged?: boolean;
  settingsPath: string;
  updatedAt: string;
  appearance?: AppearanceSettings;
}

