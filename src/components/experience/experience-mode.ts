import { useState } from 'react';
import { appPreferencesKey } from '../settings/app-preferences';

export const experienceModes = ['beginner', 'intermediate', 'expert'] as const;
export type ExperienceMode = typeof experienceModes[number];
export const modeKey = 'mergen-experience-mode';

function initialMode(): ExperienceMode {
  // Existing links to the multi-pane demo open the workspace they describe.
  if (new URLSearchParams(window.location.search).get('demo') === '1') return 'expert';
  try {
    const saved = localStorage.getItem(modeKey);
    const selected = experienceModes.find(mode => mode === saved);
    if (selected) return selected;
    if (localStorage.getItem(appPreferencesKey) || localStorage.getItem('mergen-theme-preference')) return 'expert';
  } catch { /* Private browsing can disable storage. */ }
  return 'beginner';
}

export function useExperienceMode() {
  const [mode, setMode] = useState(initialMode);
  function chooseMode(next: ExperienceMode) {
    setMode(next);
    try { localStorage.setItem(modeKey, next); } catch { /* Keep the session preference. */ }
  }
  return { mode, chooseMode };
}
