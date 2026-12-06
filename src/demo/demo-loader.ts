// ============================================================================
// Mergen Scope — Demo Recipe Loader
// ============================================================================
// Fetches (or reads bundled ?raw assets on file://), parses with the app's own
// parsers, and builds a WorkspaceSnapshotV5 through the real workspace reducers.
// ============================================================================

import { parseMeasurementFile } from '../domain/parsers/parse-file';
import type { WorkspaceSnapshotV5 } from '../types/workspace-v5';
import { buildDemoSnapshot, type ParsedDemoFileInput } from './build-demo';
import { getDemoRecipe, type DemoId, type DemoRecipe } from './recipes';

import vnaFilterRaw from '../../demo-assets/vna/ZX75BP-1450.s2p?raw';
import sMatrixHybridCouplerRaw from '../../demo-assets/s-matrix/hybrid_coupler.s4p?raw';
import spectrumIp3Raw from '../../demo-assets/spectrum/demo_cascade_ip3_-15dBm.DAT?raw';
import scopeSineRaw from '../../demo-assets/scope/scope_1khz_sine_100ksps.csv?raw';
import antennaHornRaw from '../../demo-assets/antenna/antenna_horn.s1p?raw';
import antennaAzimuthRaw from '../../demo-assets/antenna/antenna-far-field-azimuth.csv?raw';
import eyePrbsRaw from '../../demo-assets/eye/prbs7_pcie_2g5.csv?raw';

const BUNDLED_DEMO_FILES: Readonly<Record<string, string>> = {
  'vna/ZX75BP-1450.s2p': vnaFilterRaw,
  's-matrix/hybrid_coupler.s4p': sMatrixHybridCouplerRaw,
  'spectrum/demo_cascade_ip3_-15dBm.DAT': spectrumIp3Raw,
  'scope/scope_1khz_sine_100ksps.csv': scopeSineRaw,
  'antenna/antenna_horn.s1p': antennaHornRaw,
  'antenna/antenna-far-field-azimuth.csv': antennaAzimuthRaw,
  'eye/prbs7_pcie_2g5.csv': eyePrbsRaw,
};

function demoAssetUrl(relativePath: string): string {
  const encoded = relativePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `./demo-assets/${encoded}`;
}

async function readDemoAssetText(relativePath: string): Promise<string> {
  // The built single-file app also runs from file://, where fetch cannot read local files.
  if (typeof window !== 'undefined' && window.location.protocol === 'file:') {
    const bundled = BUNDLED_DEMO_FILES[relativePath];
    if (bundled === undefined) {
      throw new Error(`Bundled demo asset not found: ${relativePath}`);
    }
    return bundled;
  }

  const response = await fetch(demoAssetUrl(relativePath));
  if (!response.ok) {
    throw new Error(`Demo file request failed (${response.status}): ${relativePath}`);
  }
  return response.text();
}

/** Fetch, parse, and build a WorkspaceSnapshotV5 for the given demo recipe. */
export async function loadDemoRecipeSnapshot(recipeOrId: DemoRecipe | DemoId): Promise<WorkspaceSnapshotV5> {
  const recipe = typeof recipeOrId === 'string' ? getDemoRecipe(recipeOrId) : recipeOrId;
  if (!recipe) {
    throw new Error(`Unknown demo id: ${String(recipeOrId)}`);
  }

  const parsedFiles = new Map<string, ParsedDemoFileInput>();
  for (const spec of recipe.files) {
    const text = await readDemoAssetText(spec.path);
    const parsed = parseMeasurementFile(text, spec.fileName);
    parsedFiles.set(spec.path, { text, parsed });
  }

  return buildDemoSnapshot(recipe, parsedFiles);
}

/** Build a demo workspace and serialize it as JSON for the existing workspace import path. */
export async function loadDemoRecipeJson(recipeOrId: DemoRecipe | DemoId): Promise<string> {
  const snapshot = await loadDemoRecipeSnapshot(recipeOrId);
  return JSON.stringify(snapshot);
}
