const storageKey = 'eac:theme';
const media = window.matchMedia('(prefers-color-scheme: dark)');
const validPreference = value => ['system', 'light', 'dark'].includes(value);
let preference = 'system';
let hostTheme;
try {
  const saved = localStorage.getItem(storageKey);
  if (validPreference(saved)) preference = saved;
} catch { /* Embedded storage may be unavailable. */ }

function applyTheme() {
  const theme = preference === 'system' ? hostTheme || (media.matches ? 'dark' : 'light') : preference;
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = `only ${theme}`;
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', `only ${theme}`);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#141821' : '#f3f5f9');
  window.dispatchEvent(new Event('eac:theme-change'));
}

export function themePreference() { return preference; }
export function setThemePreference(value) {
  if (!validPreference(value)) return;
  preference = value;
  try { localStorage.setItem(storageKey, value); } catch { /* Keep the in-memory preference. */ }
  applyTheme();
}

media.addEventListener('change', applyTheme);
window.addEventListener('storage', event => {
  if (event.key !== storageKey && event.key !== null) return;
  preference = validPreference(event.newValue) ? event.newValue : 'system';
  applyTheme();
});
window.addEventListener('message', event => {
  if (window.parent === window || event.source !== window.parent || !document.referrer) return;
  let origin;
  try { origin = new URL(document.referrer).origin; } catch { return; }
  if (event.origin !== origin || event.data?.type !== 'eac:theme' || !['light', 'dark'].includes(event.data.theme)) return;
  hostTheme = event.data.theme;
  applyTheme();
});
applyTheme();
if (window.parent !== window && document.referrer) {
  try { window.parent.postMessage({ type: 'eac:theme-ready' }, new URL(document.referrer).origin); } catch { /* No host frame available. */ }
}