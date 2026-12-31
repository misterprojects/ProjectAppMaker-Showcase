export type ColorMode = 'light' | 'dark' | 'system';

export type AccentThemeId =
  | 'cobalt'
  | 'red'
  | 'rose'
  | 'pink'
  | 'fuchsia'
  | 'purple'
  | 'violet'
  | 'indigo'
  | 'navy'
  | 'sky'
  | 'cyan'
  | 'teal'
  | 'emerald'
  | 'green'
  | 'lime'
  | 'amber'
  | 'orange'
  | 'bronze'
  | 'slate'
  | 'stone';

export type DensityMode = 'comfortable' | 'compact';
export type RadiusMode = 'rounded' | 'crisp';

export interface AppearanceSettings {
  colorMode: ColorMode;
  accentTheme: AccentThemeId;
  density: DensityMode;
  radius: RadiusMode;
}

export interface AccentPreset {
  id: AccentThemeId;
  name: string;
  description: string;
  swatchLight: string;
  swatchDark: string;
  fgDark: string;
}

export const ACCENT_PRESETS: AccentPreset[] = [
  { id: 'cobalt', name: 'Cobalt', description: 'Precision developer blue (default)', swatchLight: '#1A56DB', swatchDark: '#3B82F6', fgDark: '#FFFFFF' },
  { id: 'red', name: 'Crimson Red', description: 'Bold high-contrast red', swatchLight: '#DC2626', swatchDark: '#F87171', fgDark: '#450A0A' },
  { id: 'rose', name: 'Rose', description: 'Crisp ruby rose', swatchLight: '#E11D48', swatchDark: '#FB7185', fgDark: '#4C0519' },
  { id: 'pink', name: 'Berry Pink', description: 'Modern berry magenta', swatchLight: '#DB2777', swatchDark: '#F472B6', fgDark: '#500724' },
  { id: 'fuchsia', name: 'Fuchsia', description: 'Vibrant orchid tone', swatchLight: '#C026D3', swatchDark: '#E879F9', fgDark: '#4A044E' },
  { id: 'purple', name: 'Amethyst', description: 'Rich royal purple', swatchLight: '#7C3AED', swatchDark: '#A78BFA', fgDark: '#2E1065' },
  { id: 'violet', name: 'Violet', description: 'Balanced studio violet', swatchLight: '#6D28D9', swatchDark: '#9B87F5', fgDark: '#1E1B4B' },
  { id: 'indigo', name: 'Indigo', description: 'Deep editor indigo', swatchLight: '#4338CA', swatchDark: '#818CF8', fgDark: '#0F1033' },
  { id: 'navy', name: 'Midnight Navy', description: 'Classic architectural navy', swatchLight: '#1E3A8A', swatchDark: '#60A5FA', fgDark: '#0B1A3C' },
  { id: 'sky', name: 'Sky Blue', description: 'Airy daylight cerulean', swatchLight: '#0284C7', swatchDark: '#38BDF8', fgDark: '#082F49' },
  { id: 'cyan', name: 'Cyan', description: 'Clean technical cyan', swatchLight: '#0891B2', swatchDark: '#22D3EE', fgDark: '#083344' },
  { id: 'teal', name: 'Teal', description: 'Calm seafoam teal', swatchLight: '#0F766E', swatchDark: '#2DD4BF', fgDark: '#042F2E' },
  { id: 'emerald', name: 'Forest', description: 'Calm terminal emerald', swatchLight: '#047857', swatchDark: '#10B981', fgDark: '#052E16' },
  { id: 'green', name: 'Kelly Green', description: 'Clear operational green', swatchLight: '#15803D', swatchDark: '#4ADE80', fgDark: '#052E16' },
  { id: 'lime', name: 'Lime', description: 'Crisp chartreuse olive', swatchLight: '#4D7C0F', swatchDark: '#A3E635', fgDark: '#1A2E05' },
  { id: 'amber', name: 'Amber', description: 'Warm industrial amber', swatchLight: '#B45309', swatchDark: '#F59E0B', fgDark: '#1F1300' },
  { id: 'orange', name: 'Tangerine', description: 'Energetic burnt orange', swatchLight: '#C2410C', swatchDark: '#FB923C', fgDark: '#431407' },
  { id: 'bronze', name: 'Bronze', description: 'Muted terracotta bronze', swatchLight: '#9A3412', swatchDark: '#FDBA74', fgDark: '#431407' },
  { id: 'slate', name: 'Graphite', description: 'Minimal monochrome slate', swatchLight: '#334155', swatchDark: '#94A3B8', fgDark: '#0F172A' },
  { id: 'stone', name: 'Stone', description: 'Warm neutral stone', swatchLight: '#57534E', swatchDark: '#A8A29E', fgDark: '#1C1917' },
];

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  colorMode: 'light',
  accentTheme: 'emerald',
  density: 'comfortable',
  radius: 'rounded',
};

const STORAGE_KEY = 'appmaker:appearance:v1';

export function sanitizeAppearanceSettings(raw: unknown): AppearanceSettings {
  const parsed = (raw && typeof raw === 'object' ? raw : {}) as Partial<AppearanceSettings>;
  const validColor: ColorMode =
    parsed.colorMode === 'dark' || parsed.colorMode === 'system' || parsed.colorMode === 'light'
      ? parsed.colorMode
      : DEFAULT_APPEARANCE.colorMode;
  const validAccent: AccentThemeId = ACCENT_PRESETS.some((p) => p.id === parsed.accentTheme)
    ? (parsed.accentTheme as AccentThemeId)
    : DEFAULT_APPEARANCE.accentTheme;
  const validDensity: DensityMode =
    parsed.density === 'compact' || parsed.density === 'comfortable'
      ? parsed.density
      : DEFAULT_APPEARANCE.density;
  const validRadius: RadiusMode =
    parsed.radius === 'crisp' || parsed.radius === 'rounded'
      ? parsed.radius
      : DEFAULT_APPEARANCE.radius;

  return {
    colorMode: validColor,
    accentTheme: validAccent,
    density: validDensity,
    radius: validRadius,
  };
}

export function hasSavedLocalAppearance(): boolean {
  try {
    return Boolean(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return false;
  }
}

export function loadAppearanceSettings(): AppearanceSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_APPEARANCE;
    return sanitizeAppearanceSettings(JSON.parse(raw));
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

export function saveAppearanceSettings(settings: AppearanceSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota or privacy restrictions
  }
}

export function resolveIsDark(mode: ColorMode): boolean {
  if (mode === 'dark') return true;
  if (mode === 'light') return false;
  return (
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  );
}

export function applyAppearanceToDocument(settings: AppearanceSettings): boolean {
  const isDark = resolveIsDark(settings.colorMode);
  const root = document.documentElement;
  root.classList.toggle('dark', isDark);
  root.dataset.accent = settings.accentTheme;
  root.dataset.density = settings.density;
  root.dataset.radius = settings.radius;
  return isDark;
}
