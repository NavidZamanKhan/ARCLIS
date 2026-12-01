export const THEME_STORAGE_KEY = 'arclis.theme';
const themes = new Set(['graphite', 'silver', 'system']);

export function readTheme() {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return themes.has(saved) ? saved : 'graphite';
  } catch {
    return 'graphite';
  }
}

export function saveTheme(theme) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // The current theme still works when browser storage is unavailable.
  }
}
