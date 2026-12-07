import { afterEach, expect, it, vi } from 'vitest';
import { appPreferencesKey, readAppPreferences } from '../../src/components/settings/app-preferences';

afterEach(() => vi.unstubAllGlobals());

it.each(['standard', 'colour-blind', 'cb-protan', 'cb-deutan', 'cb-tritan'])('loads the saved %s palette', palette => {
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === appPreferencesKey ? JSON.stringify({ palette }) : null });
  expect(readAppPreferences().palette).toBe(palette);
});

it.each(['unknown', 'constructor', null])('falls back to standard for the invalid palette %s', palette => {
  vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ palette }) });
  expect(readAppPreferences().palette).toBe('standard');
});
