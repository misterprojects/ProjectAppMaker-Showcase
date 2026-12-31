import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  sanitizeAppearanceSettings,
  type AppearanceSettings,
} from '../src/shared/theme.ts';

export const DEFAULT_SERVER_PORT = 3000;
export const MIN_USER_PORT = 1024;
export const MAX_USER_PORT = 65535;

export interface PersistedServerSettings {
  port: number;
  appearance?: AppearanceSettings;
  updatedAt: string;
}

export function resolveSettingsPath(): string {
  if (process.env.APP_USER_DATA && process.env.APP_USER_DATA.trim()) {
    return path.join(process.env.APP_USER_DATA.trim(), 'settings.json');
  }
  if (process.platform === 'darwin') {
    return path.join(
      os.homedir(),
      'Library',
      'Application Support',
      'ProjectAppmaker',
      'settings.json'
    );
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'ProjectAppmaker', 'settings.json');
  }
  const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(configHome, 'ProjectAppmaker', 'settings.json');
}

function resolveLegacySettingsPaths(): string[] {
  const candidates: string[] = [];
  const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  candidates.push(path.join(configHome, 'ProjectAppmaker', 'settings.json'));
  if (process.platform === 'darwin') {
    candidates.push(
      path.join(os.homedir(), 'Library', 'Application Support', 'GoogleAIStudio Appmaker', 'settings.json')
    );
  } else if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    candidates.push(path.join(appData, 'GoogleAIStudio Appmaker', 'settings.json'));
  }
  candidates.push(path.join(configHome, 'GoogleAIStudio Appmaker', 'settings.json'));
  return candidates;
}

export function isValidUserPort(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_USER_PORT &&
    value <= MAX_USER_PORT
  );
}

export function loadServerSettings(): PersistedServerSettings {
  const primaryPath = resolveSettingsPath();
  const candidates = Array.from(new Set([primaryPath, ...resolveLegacySettingsPaths()]));

  for (const settingsPath of candidates) {
    try {
      if (!fs.existsSync(settingsPath)) continue;
      const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as Partial<PersistedServerSettings>;
      const port = isValidUserPort(parsed.port) ? parsed.port : DEFAULT_SERVER_PORT;
      const appearance = parsed.appearance
        ? sanitizeAppearanceSettings(parsed.appearance)
        : undefined;
      return {
        port,
        ...(appearance ? { appearance } : {}),
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      };
    } catch {
      // Try next candidate or fall back cleanly
    }
  }

  return {
    port: DEFAULT_SERVER_PORT,
    updatedAt: new Date().toISOString(),
  };
}

export function saveServerSettings(update: {
  port?: number;
  appearance?: unknown;
}): PersistedServerSettings {
  const current = loadServerSettings();
  let nextPort = current.port;
  if (update.port !== undefined) {
    if (!isValidUserPort(update.port)) {
      throw new Error(`Port must be a whole number between ${MIN_USER_PORT} and ${MAX_USER_PORT}.`);
    }
    nextPort = update.port;
  }

  const nextAppearance =
    update.appearance !== undefined
      ? sanitizeAppearanceSettings(update.appearance)
      : current.appearance;

  const settingsPath = resolveSettingsPath();
  const next: PersistedServerSettings = {
    port: nextPort,
    ...(nextAppearance ? { appearance: nextAppearance } : {}),
    updatedAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify(next, null, 2));
  return next;
}
