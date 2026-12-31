export function toAppSlug(input: string): string {
  const cleaned = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || 'my-project-app';
}

export function toStartupWMClass(input: string): string {
  const slug = toAppSlug(input);
  return slug
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

export function toAppId(slug: string): string {
  const safe = slug.replace(/[^a-z0-9]/g, '') || 'app';
  return `com.project.${safe}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exp);
  return `${value >= 10 || exp === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[exp]}`;
}

export function sanitizeDisplayName(input: string): string {
  return input
    .replace(/[\r\n\t\0<>:"/\\|?*]/g, '')
    .trim()
    .slice(0, 80);
}
