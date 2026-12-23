import type { RawFileRecord } from '../../types/file.ts';
import type { MixedModeConfig, MixedModePort, TouchstoneSelectionState, TouchstoneFamily, TouchstoneView, TouchstoneNetwork } from '../../types/touchstone.ts';
import type { Dataset, DatasetBasis, NetworkDataset, NetworkParameterFamily } from '../../types/dataset.ts';
import type { DisplayTrace } from '../../types/display.ts';
import {
  buildNetworkDatasetFromTouchstone,
  buildNetworkProjectionDisplayTrace,
  buildNetworkDerivedScalarTrace,
  convertMixedModeDatasetToSingleEnded,
  convertNetworkDataset,
  convertNetworkDatasetToMixedMode,
} from '../dataset-builders.ts';
import { resolveDatasetCapabilities } from '../dataset-capabilities.ts';
import { adaptDisplayTracesToLegacyTraces } from '../display-trace-adapter.ts';
import { defaultNetworkCells, hasUnmeasuredCells, isViewMeasured } from './unmeasured.ts';
import {
  defaultMixedModeConfig,
  mixedModeCellLabel,
  mixedModePortsFromConfig,
  validateMixedModeConfig,
} from './mixed-mode.ts';

function getSourceNetworkDataset(file: RawFileRecord): NetworkDataset | null {
  const existing = (file.datasets ?? []).find((dataset): dataset is NetworkDataset => dataset.family === 'network' && dataset.kind === 'source') ?? null;
  if (existing) {
    return existing;
  }
  return file.touchstoneNetwork ? buildNetworkDatasetFromTouchstone(file.touchstoneNetwork, file.fileName, file.id) : null;
}

function getDerivedNetworkDatasets(file: RawFileRecord): NetworkDataset[] {
  return (file.datasets ?? []).filter((dataset): dataset is NetworkDataset => dataset.family === 'network' && dataset.kind === 'derived');
}

/** Effective mixed-mode port pairing config for a single-ended Touchstone file. */
export function effectiveMixedModeConfig(file: RawFileRecord): MixedModeConfig | null {
  const portCount = file.touchstoneNetwork?.portCount ?? 0;
  if (portCount < 2 || file.touchstoneNetwork?.mixedModeOrder) return null;
  if (file.mixedModeConfig && validateMixedModeConfig(file.mixedModeConfig, portCount)) {
    return file.mixedModeConfig;
  }
  return defaultMixedModeConfig(portCount, 'adjacent');
}

/** Resolve the mixed-mode port descriptors for a Touchstone file (native [Mixed-Mode Order] or derived from config). */
export function resolveMixedModePorts(file: RawFileRecord): readonly MixedModePort[] | null {
  const network = file.touchstoneNetwork;
  if (!network || network.portCount < 2) return null;
  if (network.mixedModeOrder && network.mixedModeOrder.length === network.portCount) {
    return network.mixedModeOrder;
  }
  const config = effectiveMixedModeConfig(file);
  return config ? mixedModePortsFromConfig(config) : null;
}

function sameMixedModePorts(a: readonly MixedModePort[] | undefined, b: readonly MixedModePort[] | undefined): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return a.every((p, i) => {
    const q = b[i];
    if (!q || p.kind !== q.kind || p.index !== q.index) return false;
    return p.kind === 'S' && q.kind === 'S'
      ? p.port === q.port
      : p.kind !== 'S' && q.kind !== 'S' && p.pos === q.pos && p.neg === q.neg;
  });
}

function getOrCreateDataset(file: RawFileRecord, family: TouchstoneFamily, cache: Map<TouchstoneFamily, NetworkDataset>): NetworkDataset | null {
  if (cache.has(family)) {
    return cache.get(family) ?? null;
  }

  const source = getSourceNetworkDataset(file);
  if (!source) {
    return null;
  }
  // Another family would be calculated from zeros in place of what nobody measured.
  if (family !== (source.basis === 'mixed-mode' ? 'MM' : 'S') && hasUnmeasuredCells(file.meta)) return null;

  if (family === 'MM') {
    if (source.basis === 'mixed-mode') {
      cache.set('MM', source);
      return source;
    }
    const config = effectiveMixedModeConfig(file);
    if (!config) return null;
    const expectedPorts = mixedModePortsFromConfig(config);
    const existing = getDerivedNetworkDatasets(file).find(
      (dataset) => dataset.parameterFamily === 'S' && dataset.basis === 'mixed-mode' && sameMixedModePorts(dataset.mixedModePorts, expectedPorts),
    ) ?? null;
    if (existing) {
      cache.set('MM', existing);
      return existing;
    }
    const derived = convertNetworkDatasetToMixedMode(source, config);
    if (derived) cache.set('MM', derived);
    return derived;
  }

  if (family === 'S') {
    if (source.basis === 'single-ended') {
      cache.set('S', source);
      return source;
    }
    const existing = getDerivedNetworkDatasets(file).find(
      (dataset) => dataset.parameterFamily === 'S' && dataset.basis === 'single-ended',
    ) ?? null;
    if (existing) {
      cache.set('S', existing);
      return existing;
    }
    const derived = convertMixedModeDatasetToSingleEnded(source);
    if (derived) cache.set('S', derived);
    return derived;
  }

  const singleEnded = getOrCreateDataset(file, 'S', cache);
  if (!singleEnded) {
    return null;
  }

  const existing = getDerivedNetworkDatasets(file).find(
    (dataset) => dataset.parameterFamily === family && dataset.basis === 'single-ended',
  ) ?? null;
  if (existing) {
    cache.set(family, existing);
    return existing;
  }

  const derived = convertNetworkDataset(singleEnded, family);
  if (derived) {
    cache.set(family, derived);
  }
  return derived;
}

function viewToComponent(view: Exclude<TouchstoneView, 'Group delay'>): 'magnitude-db' | 'magnitude-linear' | 'phase' | 'real' | 'imag' | 'vswr' | 'return-loss' {
  if (view === 'dB') return 'magnitude-db';
  if (view === 'Mag') return 'magnitude-linear';
  if (view === 'Phase') return 'phase';
  if (view === 'Real') return 'real';
  if (view === 'VSWR') return 'vswr';
  if (view === 'Return loss') return 'return-loss';
  return 'imag';
}

function componentToView(component: string): TouchstoneView | null {
  if (component === 'magnitude-db') return 'dB';
  if (component === 'magnitude-linear') return 'Mag';
  if (component === 'phase') return 'Phase';
  if (component === 'real') return 'Real';
  if (component === 'imag') return 'Imag';
  if (component === 'vswr') return 'VSWR';
  if (component === 'return-loss') return 'Return loss';
  if (component === 'group-delay') return 'Group delay';
  return null;
}

function getAllowedViews(family: TouchstoneFamily): readonly TouchstoneView[] {
  return family === 'S' || family === 'MM'
    ? ['dB', 'Mag', 'Phase', 'Real', 'Imag', 'VSWR', 'Return loss', 'Group delay']
    : ['Mag', 'Phase', 'Real', 'Imag', 'Group delay'];
}

function getFamilyDefaultView(family: TouchstoneFamily): TouchstoneView {
  return family === 'S' || family === 'MM' ? 'dB' : 'Mag';
}

function sanitizeView(family: TouchstoneFamily, view: TouchstoneView): TouchstoneView {
  return getAllowedViews(family).includes(view) ? view : getFamilyDefaultView(family);
}

function parameterCellName(dataset: NetworkDataset, family: TouchstoneFamily, row: number, col: number): string {
  if (family === 'MM' && dataset.mixedModePorts) {
    const rowPort = dataset.mixedModePorts[row - 1];
    const colPort = dataset.mixedModePorts[col - 1];
    if (rowPort && colPort) return mixedModeCellLabel(rowPort, colPort);
  }
  // Same form as the matrix: `S1,11` and `S11,1` would both read S111.
  return `${family}${row}${dataset.portCount >= 10 ? ',' : ''}${col}`;
}

function makeTouchstoneTraceLabel(file: RawFileRecord, cellName: string, view: TouchstoneView): string {
  return `${file.fileName} ${cellName} ${view}`;
}

function makeTouchstoneTraceBaseName(file: RawFileRecord, cellName: string, view: TouchstoneView): string {
  return `${file.fileName.replace(/\.[^.]+$/, '')}_${cellName}_${view}__${file.id}`;
}

function makeUniqueInstanceKey(file: RawFileRecord, cellName: string, view: TouchstoneView): string {
  const baseName = makeTouchstoneTraceBaseName(file, cellName, view);
  const existing = new Set((file.displayTraces ?? []).map(display => display.compat?.legacyTraceName ?? ''));
  let next = 1;
  while (existing.has(`${baseName}__${next}`)) next += 1;
  return String(next);
}

/** Default selection state for a new Touchstone file. */
export function makeDefaultTouchstoneState(file: RawFileRecord): TouchstoneSelectionState {
  const portCount = file.touchstoneNetwork?.portCount ?? 0;
  const isNativeMixed = Boolean(file.touchstoneNetwork?.mixedModeOrder?.length);
  const selectedCellsByFamily: Record<TouchstoneFamily, Record<string, TouchstoneView[]>> = {
    S: {}, MM: {}, Y: {}, Z: {}, ABCD: {}
  };

  if (!isNativeMixed) {
    for (const { row, col } of defaultNetworkCells(portCount, file.meta)) {
      selectedCellsByFamily.S[`${row + 1}:${col + 1}`] = ['dB'];
    }
  }

  return {
    activeFamily: isNativeMixed ? 'MM' : 'S',
    isExpanded: true,
    activeViewByFamily: { S: 'dB', MM: 'dB', Y: 'Mag', Z: 'Mag', ABCD: 'Mag' },
    selectedCellsByFamily,
  };
}

/** Recover selections from persisted display traces when loading older workspaces. */
export function touchstoneStateFromFile(file: RawFileRecord): TouchstoneSelectionState {
  const state = makeDefaultTouchstoneState(file);
  state.selectedCellsByFamily.S = {};
  state.selectedCellsByFamily.MM = {};
  state.selectedCellsByFamily.Y = {};
  state.selectedCellsByFamily.Z = {};
  state.selectedCellsByFamily.ABCD = {};
  for (const display of file.displayTraces ?? []) {
    const source = display.source;
    if (source.sourceType !== 'network-parameter') continue;
    const family: TouchstoneFamily | null = source.parameterFamily === 'S' && source.basis === 'mixed-mode'
      ? 'MM'
      : (['S', 'Y', 'Z', 'ABCD'] as const).includes(source.parameterFamily as 'S' | 'Y' | 'Z' | 'ABCD')
        ? (source.parameterFamily as TouchstoneFamily)
        : null;
    if (!family) continue;
    const view = componentToView(source.component);
    if (!view) continue;
    const key = `${source.row + 1}:${source.col + 1}`;
    const existing = state.selectedCellsByFamily[family][key] ?? [];
    if (!existing.includes(view)) state.selectedCellsByFamily[family][key] = [...existing, view];
  }
  return {
    ...state,
    ...file.touchstoneControls,
    // The other families cannot be calculated, so do not come back to one.
    ...(hasUnmeasuredCells(file.meta) ? { activeFamily: state.activeFamily } : {}),
    activeViewByFamily: { ...state.activeViewByFamily, ...file.touchstoneControls?.activeViewByFamily },
    isExpanded: file.matrixOpen ?? state.isExpanded,
  };
}

/** Clone a Touchstone selection state object. */
export function cloneTouchstoneSelectionState(state: TouchstoneSelectionState): TouchstoneSelectionState {
  const cloneFamilySelections = (source: Record<string, TouchstoneView[]>): Record<string, TouchstoneView[]> => {
    const result: Record<string, TouchstoneView[]> = {};
    Object.keys(source || {}).forEach((key) => {
      result[key] = [...(source[key] || [])];
    });
    return result;
  };

  return {
    ...state,
    activeViewByFamily: { ...state.activeViewByFamily },
    selectedCellsByFamily: {
      S: cloneFamilySelections(state.selectedCellsByFamily.S),
      MM: cloneFamilySelections(state.selectedCellsByFamily.MM),
      Y: cloneFamilySelections(state.selectedCellsByFamily.Y),
      Z: cloneFamilySelections(state.selectedCellsByFamily.Z),
      ABCD: cloneFamilySelections(state.selectedCellsByFamily.ABCD),
    },
  };
}

function collectDatasets(sourceDataset: NetworkDataset, file: RawFileRecord, cache: Map<TouchstoneFamily, NetworkDataset>): Dataset[] {
  const byId = new Map<string, Dataset>();
  byId.set(sourceDataset.id, sourceDataset);
  for (const existing of file.datasets ?? []) {
    if (!byId.has(existing.id)) byId.set(existing.id, existing);
  }
  for (const dataset of cache.values()) {
    byId.set(dataset.id, dataset);
  }
  return Array.from(byId.values());
}

export function appendTouchstoneDisplayTrace(
  file: RawFileRecord,
  selectionState: TouchstoneSelectionState,
  family: TouchstoneFamily,
  row: number,
  col: number,
  requestedView?: TouchstoneView,
): RawFileRecord {
  if (!isViewMeasured(file.meta, family, row - 1, col - 1)) return file;
  const datasetCache = new Map<TouchstoneFamily, NetworkDataset>();
  const sourceDataset = getSourceNetworkDataset(file);
  if (!sourceDataset) {
    return file;
  }
  datasetCache.set(sourceDataset.basis === 'mixed-mode' ? 'MM' : 'S', sourceDataset);

  const dataset = getOrCreateDataset(file, family, datasetCache);
  if (!dataset) {
    return file;
  }

  const view = sanitizeView(family, requestedView ?? selectionState.activeViewByFamily[family]);
  if ((view === 'VSWR' || view === 'Return loss') && ((family !== 'S' && family !== 'MM') || row !== col)) return file;
  const cellName = parameterCellName(dataset, family, row, col);
  const instanceKey = makeUniqueInstanceKey(file, cellName, view);
  const baseName = makeTouchstoneTraceBaseName(file, cellName, view);
  const args = {
    row: row - 1,
    col: col - 1,
    label: `${cellName} ${view}`,
    legacyTraceName: `${baseName}__${instanceKey}`,
    legacyDisplayName: makeTouchstoneTraceLabel(file, cellName, view),
  };
  const nextTrace = view === 'Group delay'
    ? buildNetworkDerivedScalarTrace(dataset, { ...args, metric: 'group-delay', instanceKey })
    : buildNetworkProjectionDisplayTrace(dataset, { ...args, component: viewToComponent(view), instanceKey });
  if (!nextTrace) return file;
  const projection = view === 'Group delay' ? { ...nextTrace, kind: 'dataset-projection' as const } : nextTrace;

  const nextDisplayTraces = [...(file.displayTraces ?? []), projection];
  const datasets = collectDatasets(sourceDataset, file, datasetCache);

  return {
    ...file,
    datasets,
    displayTraces: nextDisplayTraces,
    traces: adaptDisplayTracesToLegacyTraces(datasets, nextDisplayTraces.filter((displayTrace) => !displayTrace.hidden), file),
  };
}

/**
 * Update a single-ended Touchstone file's mixed-mode port pairing and live-recompute
 * all existing mixed-mode display traces. Traces whose mode/index still exists keep
 * their id and legacyTraceName (preserving pane memberships, colors, and markers);
 * traces whose port index no longer exists are dropped and returned in removedTraceNames.
 */
export function recomputeMixedModeFile(
  file: RawFileRecord,
  nextConfig: MixedModeConfig,
): { readonly file: RawFileRecord; readonly removedTraceNames: readonly string[] } {
  const sourceDataset = getSourceNetworkDataset(file);
  if (!sourceDataset || sourceDataset.basis !== 'single-ended') {
    return { file, removedTraceNames: [] };
  }
  if (!validateMixedModeConfig(nextConfig, sourceDataset.portCount)) {
    return { file, removedTraceNames: [] };
  }

  const nextMmDataset = convertNetworkDatasetToMixedMode(sourceDataset, nextConfig);
  if (!nextMmDataset || !nextMmDataset.mixedModePorts) {
    return { file, removedTraceNames: [] };
  }

  const oldMmDataset = getDerivedNetworkDatasets(file).find(
    (dataset) => dataset.parameterFamily === 'S' && dataset.basis === 'mixed-mode',
  );
  const oldPorts = oldMmDataset?.mixedModePorts ?? resolveMixedModePorts(file) ?? [];
  const nextPorts = nextMmDataset.mixedModePorts;
  const findNextPortIndex = (port: MixedModePort | undefined): number => {
    if (!port) return -1;
    return nextPorts.findIndex((candidate) => candidate.kind === port.kind && candidate.index === port.index);
  };

  const nextDatasets: Dataset[] = [
    sourceDataset,
    ...(file.datasets ?? []).filter(
      (dataset) =>
        dataset.id !== sourceDataset.id
        && !(dataset.family === 'network' && dataset.kind === 'derived' && dataset.basis === 'mixed-mode'),
    ),
    nextMmDataset,
  ];

  const removedTraceNames: string[] = [];
  const nextDisplayTraces: DisplayTrace[] = [];

  for (const display of file.displayTraces ?? []) {
    const source = display.source;
    if (source.sourceType !== 'network-parameter' || source.basis !== 'mixed-mode') {
      nextDisplayTraces.push(display);
      continue;
    }
    const oldRowPort = oldPorts[source.row];
    const oldColPort = oldPorts[source.col];
    const newRow = findNextPortIndex(oldRowPort);
    const newCol = findNextPortIndex(oldColPort);
    const view = componentToView(source.component);
    if (newRow < 0 || newCol < 0 || !view) {
      removedTraceNames.push(display.compat?.legacyTraceName ?? display.id);
      continue;
    }
    const newRowPort = nextPorts[newRow];
    const newColPort = nextPorts[newCol];
    const cellName = newRowPort && newColPort ? mixedModeCellLabel(newRowPort, newColPort) : `MM${newRow + 1}${newCol + 1}`;
    const legacyTraceName = display.compat?.legacyTraceName ?? display.id;
    const legacyDisplayName = display.compat?.legacyDisplayName ?? makeTouchstoneTraceLabel(file, cellName, view);
    const args = {
      row: newRow,
      col: newCol,
      label: `${cellName} ${view}`,
      legacyTraceName,
      legacyDisplayName,
    };
    const rebuilt = view === 'Group delay'
      ? buildNetworkDerivedScalarTrace(nextMmDataset, { ...args, metric: 'group-delay' })
      : buildNetworkProjectionDisplayTrace(nextMmDataset, { ...args, component: viewToComponent(view) });
    if (!rebuilt) {
      removedTraceNames.push(legacyTraceName);
      continue;
    }
    nextDisplayTraces.push({
      ...rebuilt,
      id: display.id,
      kind: 'dataset-projection',
      hidden: display.hidden,
      interpolation: display.interpolation,
      compat: {
        ...display.compat,
        legacyTraceName,
        legacyDisplayName,
      },
    });
  }

  const nextFile: RawFileRecord = {
    ...file,
    mixedModeConfig: nextConfig,
    datasets: nextDatasets,
    displayTraces: nextDisplayTraces,
    traces: adaptDisplayTracesToLegacyTraces(nextDatasets, nextDisplayTraces.filter((d) => !d.hidden), { ...file, mixedModeConfig: nextConfig }),
  };

  return { file: nextFile, removedTraceNames };
}

/** Reconcile datasets/display traces for a Touchstone file based on selections. */
export function reconcileTouchstoneFileSelections(file: RawFileRecord, selectionState: TouchstoneSelectionState): RawFileRecord {
  const sourceDataset = getSourceNetworkDataset(file);
  if (!sourceDataset) {
    return file;
  }

  const datasetCache = new Map<TouchstoneFamily, NetworkDataset>();
  datasetCache.set(sourceDataset.basis === 'mixed-mode' ? 'MM' : 'S', sourceDataset);

  const nextDisplayTraces: DisplayTrace[] = [];
  const families: TouchstoneFamily[] = ['S', 'MM', 'Y', 'Z', 'ABCD'];

  families.forEach((family) => {
    const familyCells = selectionState.selectedCellsByFamily[family] || {};
    Object.keys(familyCells).forEach((key) => {
      const [rowString, colString] = key.split(':');
      const row = Math.max(1, parseInt(rowString || '1', 10));
      const col = Math.max(1, parseInt(colString || '1', 10));
      const dataset = getOrCreateDataset(file, family, datasetCache);
      if (!dataset) {
        return;
      }

      const cellName = parameterCellName(dataset, family, row, col);
      (familyCells[key] || []).forEach((view) => {
        const safeView = sanitizeView(family, view);
        if ((safeView === 'VSWR' || safeView === 'Return loss') && ((family !== 'S' && family !== 'MM') || row !== col)) return;
        const args = { row: row - 1, col: col - 1, label: `${cellName} ${safeView}`, legacyTraceName: makeTouchstoneTraceBaseName(file, cellName, safeView), legacyDisplayName: makeTouchstoneTraceLabel(file, cellName, safeView) };
        const display = safeView === 'Group delay' ? buildNetworkDerivedScalarTrace(dataset, { ...args, metric: 'group-delay' }) : buildNetworkProjectionDisplayTrace(dataset, { ...args, component: viewToComponent(safeView) });
        if (display) nextDisplayTraces.push(safeView === 'Group delay' ? { ...display, kind: 'dataset-projection' } : display);
      });
    });
  });

  const datasets = collectDatasets(sourceDataset, file, datasetCache);
  const traces = adaptDisplayTracesToLegacyTraces(datasets, nextDisplayTraces, file);

  return {
    ...file,
    datasets,
    displayTraces: nextDisplayTraces,
    traces,
  };
}

function makeEmptyDerivedNetworkDataset(
  sourceDataset: NetworkDataset,
  file: RawFileRecord,
  parameterFamily: NetworkParameterFamily,
  basis: DatasetBasis,
): NetworkDataset {
  const suffix = `${parameterFamily.toLowerCase()}-${basis}-empty`;
  return {
    id: `network-${sourceDataset.id}-${suffix}`,
    family: 'network',
    kind: 'derived',
    label: `${sourceDataset.label} ${parameterFamily}`,
    fileId: file.id,
    fileName: file.fileName,
    isUniform: false,
    provenance: {
      rootDatasetIds: sourceDataset.provenance.rootDatasetIds,
      transformSteps: [
        {
          id: `transform-${sourceDataset.id}-${suffix}`,
          kind: basis === 'mixed-mode' ? 'mixed-mode-conversion' : 'network-conversion',
          label: `Convert ${sourceDataset.parameterFamily} -> ${parameterFamily}`,
          params: { from: sourceDataset.parameterFamily, to: parameterFamily },
          inputDatasetIds: [sourceDataset.id],
        },
      ],
    },
    capabilities: resolveDatasetCapabilities('network', 'derived', { portCount: sourceDataset.portCount }),
    xDomain: 'frequency',
    parameterFamily,
    basis,
    portCount: sourceDataset.portCount,
    referenceOhms: sourceDataset.referenceOhms,
    samples: [],
  };
}

/**
 * Replace a network file's TouchstoneNetwork in place (e.g. for a live sweep),
 * rebuilding fresh source/derived datasets and every existing display trace
 * while preserving trace IDs, labels, hidden flags, order, and compat metadata.
 */
export function updateNetworkFile(file: RawFileRecord, network: TouchstoneNetwork): RawFileRecord {
  if (!file.touchstoneNetwork || file.touchstoneNetwork.portCount !== network.portCount) {
    return file;
  }

  const sourceDataset = buildNetworkDatasetFromTouchstone(network, file.fileName, file.id);
  const freshStub: RawFileRecord = {
    ...file,
    touchstoneNetwork: network,
    datasets: [sourceDataset],
  };
  const datasetCache = new Map<TouchstoneFamily, NetworkDataset>();
  datasetCache.set(sourceDataset.basis === 'mixed-mode' ? 'MM' : 'S', sourceDataset);

  const failedDatasets = new Map<string, NetworkDataset>();
  const nextDisplayTraces: DisplayTrace[] = [];

  for (const display of file.displayTraces ?? []) {
    const source = display.source;
    if (source.sourceType !== 'network-parameter') {
      nextDisplayTraces.push(display);
      continue;
    }

    const family: TouchstoneFamily | null =
      source.parameterFamily === 'S' && source.basis === 'mixed-mode'
        ? 'MM'
        : source.parameterFamily === 'S'
          || source.parameterFamily === 'Y'
          || source.parameterFamily === 'Z'
          || source.parameterFamily === 'ABCD'
          ? source.parameterFamily
          : null;

    const dataset = family ? getOrCreateDataset(freshStub, family, datasetCache) : null;
    const inBounds =
      dataset !== null
      && Number.isInteger(source.row)
      && Number.isInteger(source.col)
      && source.row >= 0
      && source.col >= 0
      && source.row < dataset.portCount
      && source.col < dataset.portCount;

    if (!dataset) {
      const failKey = `${source.parameterFamily}:${source.basis}`;
      let emptyDataset = failedDatasets.get(failKey);
      if (!emptyDataset) {
        emptyDataset = makeEmptyDerivedNetworkDataset(sourceDataset, file, source.parameterFamily, source.basis);
        failedDatasets.set(failKey, emptyDataset);
      }
      nextDisplayTraces.push({
        ...display,
        datasetId: emptyDataset.id,
        provenance: {
          ...display.provenance,
          parentDatasetId: emptyDataset.id,
        },
        points: [],
      });
      continue;
    }

    if (!inBounds) {
      nextDisplayTraces.push({
        ...display,
        datasetId: dataset.id,
        provenance: {
          ...display.provenance,
          parentDatasetId: dataset.id,
        },
        points: [],
      });
      continue;
    }

    const rebuilt = (
      source.component === 'group-delay'
      || source.component === 'stability-k'
      || source.component === 'stability-mu1'
      || source.component === 'stability-mu2'
      || source.component === 'stability-muprime'
    )
      ? buildNetworkDerivedScalarTrace(dataset, {
          row: source.row,
          col: source.col,
          metric: source.component,
          label: display.label,
          legacyTraceName: display.compat?.legacyTraceName,
          legacyDisplayName: display.compat?.legacyDisplayName,
        })
      : buildNetworkProjectionDisplayTrace(dataset, {
          row: source.row,
          col: source.col,
          component: source.component,
          label: display.label,
          legacyTraceName: display.compat?.legacyTraceName,
          legacyDisplayName: display.compat?.legacyDisplayName,
        });

    if (!rebuilt) {
      nextDisplayTraces.push({
        ...display,
        datasetId: dataset.id,
        provenance: {
          ...display.provenance,
          parentDatasetId: dataset.id,
        },
        points: [],
      });
      continue;
    }

    nextDisplayTraces.push({
      ...rebuilt,
      id: display.id,
      kind: display.kind,
      label: display.label,
      hidden: display.hidden,
      interpolation: display.interpolation,
      compat: display.compat,
    });
  }

  const byId = new Map<string, Dataset>();
  byId.set(sourceDataset.id, sourceDataset);
  for (const dataset of datasetCache.values()) {
    if (!byId.has(dataset.id)) {
      byId.set(dataset.id, dataset);
    }
  }
  for (const dataset of failedDatasets.values()) {
    if (!byId.has(dataset.id)) {
      byId.set(dataset.id, dataset);
    }
  }
  const nextDatasets = Array.from(byId.values());

  const updatedStub: RawFileRecord = {
    ...file,
    touchstoneNetwork: network,
    datasets: nextDatasets,
    displayTraces: nextDisplayTraces,
  };
  const traces = adaptDisplayTracesToLegacyTraces(
    nextDatasets,
    nextDisplayTraces.filter((display) => !display.hidden),
    updatedStub,
  );

  return {
    ...updatedStub,
    traces,
  };
}
