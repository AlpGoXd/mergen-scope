import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { StoreRoot } from './stores/StoreRoot';
import { WorkGuardProvider } from './stores/work-guard-store';
import { RootBoundary } from './components/shared/CrashScreen';
import './index.css';
import './text-roles.css';
import './components/panes/pane-types.css';
import { applyAppSize } from './components/settings/app-size';
import { readExportDocumentPreferences } from './components/chart/export/export-theme-storage';
import { applyAppAppearance, readAppPreferences } from './components/settings/app-preferences';
import { readBundledPlugins } from './plugins/bundled-plugins';
import { BUILTIN_PLUGIN_IDS } from './plugins/registry';

readExportDocumentPreferences(); // Migrate the old theme before any App settings writes.
const preferences = readAppPreferences();
applyAppSize(preferences.size);
applyAppAppearance(preferences);
const bundled = readBundledPlugins(document, new Set(BUILTIN_PLUGIN_IDS));
const embed = new URL(window.location.href).searchParams.get('embed') === '1';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WorkGuardProvider embed={embed}>
      <RootBoundary>
        <StoreRoot bundled={bundled}>
          <App />
        </StoreRoot>
      </RootBoundary>
    </WorkGuardProvider>
  </StrictMode>
);
