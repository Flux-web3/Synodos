export type Theme = 'system' | 'light' | 'dark';
export const THEME_COOKIE = 'synodos_theme';

/** Unknown values fall back to the system theme. */
export const parseTheme = (v: string | undefined): Theme =>
  v === 'light' || v === 'dark' ? v : 'system';

/**
 * Apply and remember the theme on this device. A cookie, so the server renders the right theme on the
 * first byte: no flash, and no inline script (which the content security policy would refuse).
 */
export function saveTheme(theme: Theme): void {
  const root = document.documentElement;
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  if (theme === 'system') {
    delete root.dataset.theme;
    document.cookie = `${THEME_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
  } else {
    root.dataset.theme = theme;
    document.cookie = `${THEME_COOKIE}=${theme}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
  }
}
