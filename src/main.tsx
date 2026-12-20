import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { StoreRoot } from './stores/StoreRoot';
import './index.css';
import './text-roles.css';
import './components/panes/pane-types.css';
import { applyAppSize } from './components/settings/app-size';
import { readExportDocumentPreferences } from './components/chart/export/export-theme-storage';
import { applyAppAppearance, readAppPreferences } from './components/settings/app-preferences';
import { readBundledPlugins } from './plugins/bundled-plugins';
import { BUILTIN_PLUGINS } from './plugins/registry';

readExportDocumentPreferences(); // Migrate the old theme before any App settings writes.
const preferences = readAppPreferences();
applyAppSize(preferences.size);
applyAppAppearance(preferences);
const bundled = readBundledPlugins(document, new Set(BUILTIN_PLUGINS.map(({ id }) => id)));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <StoreRoot bundled={bundled}>
      <App />
    </StoreRoot>
  </StrictMode>
);
