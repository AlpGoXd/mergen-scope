import type { FileMetadata, RawFileRecord } from '../types/file';
import type { PluginComplexArray, PluginNetwork, PluginTraceInput } from '../types/plugin';
import type { TouchstoneNetwork } from '../types/touchstone';
import type { DataPoint, RawTrace, Trace } from '../types/trace';
import { buildScalarDisplayTraceFromSeriesDataset, buildSeriesDatasetFromTrace } from './dataset-builders';
import type { NormalizedPluginData } from './plugin-reading';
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
export function pluginTracesToFile(
  reading: Extract<NormalizedPluginData, { kind: 'traces' }>,
  fileId: string,
  fileName = reading.name,
): RawFileRecord {
  const meta: FileMetadata = Object.fromEntries(Object.entries(reading.meta ?? {}).map(([key, value]) => [key, String(value)]));
  const traces: RawTrace[] = [];
  const datasets = [];
  const displayTraces = [];
  for (const input of reading.traces) {
    const name = `${fileId}:plugin:${input.id}`;
    const family = input.domain === 'time' ? 'waveform' : 'spectrum';
    const data: DataPoint[] = [];
    for (let i = 0; i < input.x.length; i += 1) {
      const freq = input.x[i];
      const amp = input.y[i];
      if (freq === undefined || amp === undefined) throw new Error('Plugin trace axes no longer match.');
      data.push({ freq, amp });
    }
    const trace: RawTrace = {
      id: name, name, dn: input.name, kind: 'raw', domain: input.domain, family, data,
      sourceTraceIds: [name], operationType: null, parameters: null, paneId: null, mode: '', detector: '',
      units: { x: input.domain === 'time' ? 's' : 'Hz', y: canonicalUnit(input.yUnit) },
      file: fileName, fileId, fileName,
    };
    const dataset = buildSeriesDatasetFromTrace(trace, family, fileId, fileName);
    const series = dataset.series[0];
    if (!series) throw new Error('Plugin trace has no series.');
    const display = buildScalarDisplayTraceFromSeriesDataset(dataset, series, trace);
    datasets.push(dataset);
    displayTraces.push(display);
    traces.push({
      ...trace, id: display.id, sourceTraceIds: [display.id], isUniform: display.isUniform,
      parameters: { datasetId: dataset.id, displayTraceId: display.id, semantics: display.semantics },
    });
  }
  return { id: fileId, fileName, meta, traces, datasets, displayTraces };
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

/** Convert networks representable by the public S-parameter shape. */
export function touchstoneToPluginNetwork(network: TouchstoneNetwork, name: string): PluginNetwork | null {
  const ports = network.portCount;
  const z0 = network.referenceOhms[0];
  if (network.parameterType !== 'S' || ports < 1 || ports > 4 || !Number.isInteger(ports) || network.mixedModeOrder
    || network.samples.length < 2 || network.samples.length > 20_001 || z0 === undefined || !Number.isFinite(z0) || z0 <= 0
    || network.referenceOhms.length !== ports || network.referenceOhms.some((ohms) => ohms !== z0)) return null;
  const freqHz = network.samples.map((sample) => sample.freq);
  const s: Record<string, PluginComplexArray> = {};
  for (let row = 0; row < ports; row += 1) {
    for (let col = 0; col < ports; col += 1) {
      const re: number[] = [];
      const im: number[] = [];
      for (const sample of network.samples) {
        const cell = sample.sMatrix[row]?.[col];
        if (!cell) return null;
        re.push(cell.re);
        im.push(cell.im);
      }
      s[`S${row + 1}${col + 1}`] = { re, im };
    }
  }
  return { name, ports, z0, freqHz, s };
}
