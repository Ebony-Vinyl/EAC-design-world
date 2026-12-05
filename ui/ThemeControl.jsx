import React, { useEffect, useState } from 'react';
import { themePreference, setThemePreference } from './theme';

export default function ThemeControl() {
  const [preference, setPreference] = useState(themePreference);
  useEffect(() => {
    const update = () => setPreference(themePreference());
    window.addEventListener('eac:theme-change', update);
    return () => window.removeEventListener('eac:theme-change', update);
  }, []);
  return <select className="theme-control" aria-label="界面主题" value={preference} onChange={event => setThemePreference(event.target.value)}>
    <option value="system">跟随主题</option><option value="light">浅色</option><option value="dark">深色</option>
  </select>;
}