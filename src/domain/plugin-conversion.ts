import { makeScalarSeries, makeSpectrumDataset, makeWaveformDataset } from '../types/dataset';
import type { ScalarSample, SpectrumDataset, WaveformDataset } from '../types/dataset';
import type { ScalarDisplayTrace } from '../types/display';
import type { FileMetadata, ParsedFile, RawFileRecord } from '../types/file';
import type { PluginNetworkInput, PluginTraceInput } from '../types/plugin';
import type { TouchstoneNetwork } from '../types/touchstone';
import type { Trace } from '../types/trace';
import { buildScalarDisplayTraceFromSeriesDataset } from './dataset-builders';
import { adaptDisplayTracesToLegacyTraces } from './display-trace-adapter';
import { isUniformSpacing } from './interpolation';
import { networkParameterKey, pluginNetworkFits } from './plugin-reading';
import type { NormalizedPluginData } from './plugin-reading';
import { parseUnmeasuredCells, unmeasuredCellLabel } from './touchstone/unmeasured';
import { normalizeUnitName } from './units';

const KNOWN_UNITS = [
  'Hz', 'dBm', 'dBV', 'dBuV', 'dBW', 'dBmV', 'dBFS', 'dBc', 'dB', 'dBm/Hz', 'dBc/Hz', 'V/√Hz',
  'A/√Hz', 'V²/Hz', 'W/Hz', 'Degrees', 'Radians', 'Unitless', 'V', 'A', 'C', 'W', 'J', 'VA', 'VAR',
  'Ω', 'F', 'H', '°', '%', 'dB (S)', 'linear (S)', 'ns', 'VSWR',
];

function canonicalUnit(unit: string): string {
  const name = normalizeUnitName(unit);
  if (name === 'dbµv' || name === 'dbμv') return 'dBuV';
  if (name === 'ohm' || name === 'ohms') return 'Ω';
  return KNOWN_UNITS.find((known) => normalizeUnitName(known) === name) ?? unit;
}

/** Build the same source datasets and scalar projections used by ordinary file imports. */
export const PLUGIN_TRACES_FORMAT = 'plugin-traces';

/** More would hide each other, and slow a live chart down. The rest wait under Signals. */
export const MAX_AUTO_PLOTTED_TRACES = 16;

/** `closed` says which traces start off the chart, by position. */
export function pluginTracesToFile(
  reading: Extract<NormalizedPluginData, { kind: 'traces' }>,
  fileId: string,
  fileName = reading.name,
  closed: (index: number) => boolean = (index) => index >= MAX_AUTO_PLOTTED_TRACES,
): RawFileRecord & ParsedFile {
  const meta: FileMetadata = Object.fromEntries(Object.entries(reading.meta ?? {}).map(([key, value]) => [key, String(value)]));
  const datasets = [];
  const displayTraces = [];
  for (const input of reading.traces) {
    const name = `${fileId}:plugin:${input.id}`;
    const family = input.domain === 'time' ? 'waveform' : 'spectrum';
    const samples = new Array<ScalarSample>(input.x.length);
    for (let i = 0; i < input.x.length; i += 1) {
      const x = input.x[i];
      const y = input.y[i];
      if (x === undefined || y === undefined) throw new Error('Plugin trace axes no longer match.');
      samples[i] = { x, y };
    }
    const series = makeScalarSeries(`series-${name}`, input.name, samples,
      input.domain === 'time' ? 's' : 'Hz', canonicalUnit(input.yUnit));
    const makeDataset = family === 'waveform' ? makeWaveformDataset : makeSpectrumDataset;
    const dataset = makeDataset(`${family}-${name}`, `${fileName} ${input.name}`, [series], {
      fileId, fileName, isUniform: isUniformSpacing(input.x),
    });
    datasets.push(dataset);
    const display = buildScalarDisplayTraceFromSeriesDataset(dataset, series, { id: name, name, dn: input.name });
    displayTraces.push(closed(displayTraces.length) ? { ...display, hidden: true } : display);
  }
  const file = { id: fileId, fileName, meta, datasets, displayTraces, format: PLUGIN_TRACES_FORMAT, traces: [] };
  return { ...file, traces: adaptDisplayTracesToLegacyTraces(datasets, displayTraces.filter((display) => !display.hidden), file) };
}

/** Follow a name the device changed. A name the user typed stays; removing it later gives the device's newest one. */
function renamedByDevice(display: ScalarDisplayTrace, name: string): ScalarDisplayTrace {
  const { automaticDisplayName: automatic, legacyDisplayName: shown = display.label } = display.compat ?? {};
  if (automatic !== undefined && shown !== automatic) return { ...display, compat: { ...display.compat, automaticDisplayName: name } };
  return { ...display, label: name, compat: { ...display.compat, legacyDisplayName: name, ...(automatic !== undefined ? { automaticDisplayName: name } : {}) } };
}

/** Replace sample payloads while retaining the installed projections and their display settings. */
export function updatePluginTraceFile(file: RawFileRecord, reading: RawFileRecord): RawFileRecord {
  if (file.format !== PLUGIN_TRACES_FORMAT || reading.format !== PLUGIN_TRACES_FORMAT
    || !file.datasets || !file.displayTraces || !reading.datasets) return file;

  const updated = new Map<string, SpectrumDataset | WaveformDataset>();
  const added = new Set<string>();
  const renamed = new Map<string, string>();
  for (const fresh of reading.datasets) {
    if (fresh.family !== 'spectrum' && fresh.family !== 'waveform') return file;
    const dataset = file.datasets.find(item => item.id === fresh.id);
    if (!dataset) {
      // A channel that was turned on since the last reading.
      added.add(fresh.id);
      updated.set(fresh.id, fresh);
      continue;
    }
    if ((dataset.family !== 'spectrum' && dataset.family !== 'waveform') || dataset.family !== fresh.family) return file;
    const series = dataset.series[0];
    const freshSeries = fresh.series[0];
    if (!series || !freshSeries || series.id !== freshSeries.id
      || series.xUnit !== freshSeries.xUnit || series.yUnit !== freshSeries.yUnit) return file;
    const { label, samples } = freshSeries;
    if (label !== series.label) renamed.set(fresh.id, label);
    updated.set(fresh.id, {
      ...dataset, ...(label !== series.label ? { label: `${file.fileName} ${label}` } : {}),
      isUniform: fresh.isUniform, series: [{ ...series, label, samples }],
    });
  }
  // Known channels keep their order, whatever order the device sends.
  const datasets = [...file.datasets.map(({ id }) => id), ...added].flatMap(id => updated.get(id) ?? []);

  // The user may have deleted some of the traces, so take the samples from the datasets. A channel that was turned off is gone.
  const displayTraces: ScalarDisplayTrace[] = [];
  for (const display of file.displayTraces) {
    const dataset = datasets.find(item => item.id === display.datasetId);
    if (!dataset) continue;
    const series = dataset.series[0];
    if (display.valueType !== 'scalar' || !series) return file;
    const name = renamed.get(dataset.id);
    const current = name === undefined ? display : renamedByDevice(display, name);
    displayTraces.push({ ...current, points: series.samples, isUniform: dataset.isUniform ?? false });
  }
  let plotted = displayTraces.filter(display => !display.hidden).length;
  for (const display of reading.displayTraces ?? []) {
    if (display.valueType !== 'scalar' || !added.has(display.datasetId)) continue;
    const hidden = plotted >= MAX_AUTO_PLOTTED_TRACES;
    if (!hidden) plotted += 1;
    displayTraces.push({ ...display, hidden });
  }

  return {
    ...file, meta: reading.meta, datasets, displayTraces,
    traces: adaptDisplayTracesToLegacyTraces(datasets, displayTraces.filter(display => !display.hidden), file),
  };
}

/** Copy a display trace into the plugin input shape. App sample coordinates are in base units. */
export function traceToPluginInput(trace: Trace): PluginTraceInput {
  const x = new Float64Array(trace.data.length);
  const y = new Float64Array(trace.data.length);
  for (let i = 0; i < trace.data.length; i += 1) {
    const point = trace.data[i];
    if (!point) throw new Error('Trace has a missing sample.');
    x[i] = point.freq;
    y[i] = point.amp;
  }
  return { id: trace.id, name: trace.dn || trace.name, domain: trace.domain, x, y, yUnit: trace.units.y ?? '' };
}

/**
 * Convert networks representable by the public S-parameter shape. The app stores zeros for
 * S-parameters a device did not measure, so pass the file metadata to leave those keys out.
 */
export function touchstoneToPluginNetwork(network: TouchstoneNetwork, name: string, meta?: FileMetadata): PluginNetworkInput | null {
  const ports = network.portCount;
  const z0 = network.referenceOhms[0];
  if (network.parameterType !== 'S' || !pluginNetworkFits(ports, network.samples.length, ports * ports) || network.mixedModeOrder
    || z0 === undefined || !Number.isFinite(z0) || z0 <= 0
    || network.referenceOhms.length !== ports || network.referenceOhms.some((ohms) => ohms !== z0)) return null;
  const freqHz = network.samples.map((sample) => sample.freq);
  const unmeasured = parseUnmeasuredCells(meta);
  const s: Record<string, PluginNetworkInput['s'][string]> = {};
  for (let row = 0; row < ports; row += 1) {
    for (let col = 0; col < ports; col += 1) {
      if (unmeasured.has(unmeasuredCellLabel(row, col))) continue;
      const re: number[] = [];
      const im: number[] = [];
      for (const sample of network.samples) {
        const cell = sample.sMatrix[row]?.[col];
        if (!cell) return null;
        re.push(cell.re);
        im.push(cell.im);
      }
      s[networkParameterKey('S', row + 1, col + 1)] = { re, im };
    }
  }
  return { name: name.trim().slice(0, 120) || 'Network', ports, z0, freqHz, s };
}
