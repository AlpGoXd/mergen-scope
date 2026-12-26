import type { NetworkDataset, NetworkMatrixSample, NetworkParameterFamily, ScalarSeries, SpectrumDataset, WaveformDataset } from '../types/dataset';
import type { ComplexDisplayPoint, DisplayTrace, ScalarDisplayPoint, ScalarDisplayTrace } from '../types/display';
import type { MixedModeConfig, TouchstoneNetwork } from '../types/touchstone';
import type { Trace } from '../types/trace';
import { makeDatasetCapabilities, makeRootProvenance } from './dataset-capabilities';
import { isUniformDataPoints, isUniformSpacing } from './interpolation';
import { sToAbcd } from './touchstone/abcd';
import {
  canInvertMixedModeOrder,
  computeMixedModeReferenceOhms,
  computeSingleEndedReferenceOhmsFromMixedMode,
  convertMixedModeToSingleEndedMatrix,
  convertSingleEndedToMixedModeMatrix,
  mixedModePortsFromConfig,
  validateMixedModeConfig,
} from './touchstone/mixed-mode';
import { computeTwoPortStability, convertSMatrixToYMatrix, convertSMatrixToZMatrix } from './touchstone-math';

function makeDatasetId(prefix: string, suffix: string): string {
  return `${prefix}-${suffix}`;
}

function makeDisplayTraceId(prefix: string, suffix: string): string {
  return `${prefix}-${suffix}`;
}

interface SeriesSamples {
  readonly samples: ScalarSeries['samples'];
  readonly uniform: boolean;
}

// Sample arrays are never changed in place, so the same trace data always gives the same samples and back.
const samplesByData = new WeakMap<Trace['data'], SeriesSamples>();
const dataBySamples = new WeakMap<ScalarSeries['samples'], Trace['data']>();

function seriesSamples(data: Trace['data']): SeriesSamples {
  const cached = samplesByData.get(data);
  if (cached) return cached;
  const made = { samples: data.map((point) => ({ x: point.freq, y: point.amp })), uniform: isUniformDataPoints(data) };
  samplesByData.set(data, made);
  dataBySamples.set(made.samples, data);
  return made;
}

/** The trace data that `samples` was built from, when it came from buildSeriesDatasetFromTrace. */
export function traceDataOfSamples(samples: ScalarSeries['samples']): Trace['data'] | undefined {
  return dataBySamples.get(samples);
}

export function buildSeriesDatasetFromTrace(
  trace: Trace,
  family: 'spectrum' | 'waveform',
  fileId?: string | number | null,
  fileName?: string | null,
): SpectrumDataset | WaveformDataset {
  const datasetId = makeDatasetId(family, trace.id);
  const seriesId = makeDatasetId('series', trace.id);
  const shared = seriesSamples(trace.data);
  const series: ScalarSeries = {
    id: seriesId,
    label: trace.dn || trace.name,
    xUnit: trace.units.x,
    yUnit: trace.units.y,
    samples: shared.samples,
  };
  const base = {
    id: datasetId,
    family,
    kind: 'source' as const,
    label: trace.file ? `${trace.file} ${trace.dn || trace.name}` : (trace.dn || trace.name),
    fileId,
    fileName,
    isUniform: trace.envelopeOf !== undefined ? false : shared.uniform,
    ...(trace.envelopeOf !== undefined ? { envelopeOf: trace.envelopeOf } : {}),
    provenance: makeRootProvenance(datasetId),
    capabilities: makeDatasetCapabilities(family),
  };

  if (family === 'spectrum') {
    return {
      ...base,
      family: 'spectrum',
      xDomain: 'frequency',
      series: [series],
    };
  }

  return {
    ...base,
    family: 'waveform',
    xDomain: 'time',
    series: [series],
  };
}

export function buildScalarDisplayTraceFromSeriesDataset(
  dataset: SpectrumDataset | WaveformDataset,
  series: ScalarSeries,
  trace: Pick<Trace, 'id' | 'name' | 'dn' | 'envelopeOf' | 'interpolation'>,
): ScalarDisplayTrace {
  const semantics = dataset.family === 'waveform' ? 'time-amplitude' : 'magnitude';
  const points: readonly ScalarDisplayPoint[] = series.samples;
  const envelopeOf = trace.envelopeOf ?? dataset.envelopeOf;
  return {
    id: makeDisplayTraceId('display', trace.id),
    kind: 'dataset-projection',
    label: series.label,
    datasetId: dataset.id,
    family: dataset.family,
    isUniform: dataset.isUniform ?? false,
    ...(envelopeOf !== undefined ? { envelopeOf } : {}),
    interpolation: trace.interpolation,
    provenance: {
      parentDatasetId: dataset.id,
      parentDisplayTraceIds: [],
      transformSteps: [],
    },
    source: {
      sourceType: 'series',
      datasetFamily: dataset.family,
      seriesId: series.id,
    },
    supportedViews: ['cartesian'],
    defaultView: 'cartesian',
    compat: {
      legacyTraceName: trace.name,
      legacyDisplayName: trace.dn || trace.name,
    },
    valueType: 'scalar',
    xUnit: series.xUnit ? String(series.xUnit) : null,
    yUnit: series.yUnit ? String(series.yUnit) : null,
    semantics,
    points,
  };
}

export function buildNetworkDatasetFromTouchstone(network: TouchstoneNetwork, fileName: string, fileId?: string | number | null): NetworkDataset {
  const datasetId = makeDatasetId('network', String(fileId ?? fileName));
  const samples: NetworkMatrixSample[] = network.samples.map((sample) => ({
    freqHz: sample.freq,
    matrix: sample.sMatrix,
  }));

  const isMixedMode = Array.isArray(network.mixedModeOrder) && network.mixedModeOrder.length === network.portCount;
  return {
    id: datasetId,
    family: 'network',
    kind: 'source',
    label: fileName,
    fileId,
    fileName,
    isUniform: isUniformSpacing(samples.map((sample) => sample.freqHz)),
    provenance: makeRootProvenance(datasetId),
    capabilities: makeDatasetCapabilities('network', { portCount: network.portCount }),
    xDomain: 'frequency',
    parameterFamily: network.parameterType === 'G' || network.parameterType === 'H' ? 'S' : network.parameterType,
    basis: isMixedMode ? 'mixed-mode' : 'single-ended',
    ...(isMixedMode ? { mixedModePorts: network.mixedModeOrder } : {}),
    portCount: network.portCount,
    referenceOhms: network.referenceOhms,
    samples,
  };
}

function complexPointsFromNetwork(dataset: NetworkDataset, row: number, col: number): ComplexDisplayPoint[] {
  return dataset.samples.flatMap((sample) => {
    const value = sample.matrix[row]?.[col];
    if (!value) {
      return [];
    }
    return [{ x: sample.freqHz, re: value.re, im: value.im }];
  });
}

function scalarPointsFromNetwork(
  dataset: NetworkDataset,
  row: number,
  col: number,
  component: 'magnitude-db' | 'magnitude-linear' | 'phase' | 'real' | 'imag' | 'vswr' | 'return-loss',
): ScalarDisplayPoint[] {
  const complexPoints = complexPointsFromNetwork(dataset, row, col);
  return complexPoints.flatMap((point) => {
    const magnitude = Math.hypot(point.re, point.im);
    if (component === 'magnitude-db') {
      return [{ x: point.x, y: magnitude > 0 ? 20 * Math.log10(magnitude) : -300 }];
    }
    if (component === 'magnitude-linear') {
      return [{ x: point.x, y: magnitude }];
    }
    if (component === 'phase') {
      return [{ x: point.x, y: Math.atan2(point.im, point.re) * 180 / Math.PI }];
    }
    if (component === 'real') {
      return [{ x: point.x, y: point.re }];
    }
    if (component === 'imag') {
      return [{ x: point.x, y: point.im }];
    }
    if (component === 'vswr') {
      if (magnitude >= 1) {
        return [];
      }
      return [{ x: point.x, y: (1 + magnitude) / (1 - magnitude) }];
    }
    if (component === 'return-loss') {
      return [{ x: point.x, y: magnitude > 0 ? -20 * Math.log10(magnitude) : 300 }];
    }
    return [{ x: point.x, y: magnitude }];
  });
}

export function buildNetworkProjectionDisplayTrace(
  dataset: NetworkDataset,
  args: {
    row: number;
    col: number;
    component: 'complex' | 'magnitude-db' | 'magnitude-linear' | 'phase' | 'real' | 'imag' | 'vswr' | 'return-loss';
    label: string;
    legacyTraceName?: string;
    legacyDisplayName?: string;
    instanceKey?: string;
  },
): DisplayTrace {
  const { row, col, component, label, legacyTraceName, legacyDisplayName, instanceKey } = args;
  const suffix = instanceKey ? `-${instanceKey}` : '';
  const id = makeDisplayTraceId('network-display', `${dataset.id}-${dataset.parameterFamily}-${row}-${col}-${component}${suffix}`);
  const common = {
    id,
    kind: 'dataset-projection' as const,
    label,
    datasetId: dataset.id,
    family: dataset.family,
    isUniform: dataset.isUniform ?? false,
    provenance: {
      parentDatasetId: dataset.id,
      parentDisplayTraceIds: [],
      transformSteps: [],
    },
    source: {
      sourceType: 'network-parameter' as const,
      parameterFamily: dataset.parameterFamily,
      basis: dataset.basis,
      row,
      col,
      component,
    },
    supportedViews: component === 'complex' ? ['cartesian', 'smith', 'polar'] as const : ['cartesian'] as const,
    defaultView: component === 'complex' ? 'smith' as const : 'cartesian' as const,
    compat: {
      legacyTraceName,
      legacyDisplayName,
    },
  };

  if (component === 'complex') {
    return {
      ...common,
      valueType: 'complex',
      xUnit: 'Hz',
      valueUnit: dataset.parameterFamily === 'Y' ? 'S' : dataset.parameterFamily === 'Z' ? 'Ohm' : null,
      semantics: dataset.parameterFamily === 'Z' ? 'impedance' : dataset.parameterFamily === 'Y' ? 'admittance' : 'network-parameter',
      points: complexPointsFromNetwork(dataset, row, col),
    };
  }

  const semanticsMap: Record<'magnitude-db' | 'magnitude-linear' | 'phase' | 'real' | 'imag' | 'vswr' | 'return-loss', ScalarDisplayTrace['semantics']> = {
    'magnitude-db': 'magnitude',
    'magnitude-linear': 'magnitude',
    phase: 'phase',
    real: 'real',
    imag: 'imag',
    vswr: 'vswr',
    'return-loss': 'return-loss',
  };

  return {
    ...common,
    valueType: 'scalar',
    xUnit: 'Hz',
    yUnit: component === 'phase' ? 'Degrees' : component === 'vswr' ? 'VSWR' : component === 'return-loss' || component === 'magnitude-db' ? 'dB' : dataset.parameterFamily === 'Y' ? 'S' : dataset.parameterFamily === 'Z' ? 'Ohm' : dataset.parameterFamily === 'ABCD' && row === 0 && col === 1 ? 'Ohm' : dataset.parameterFamily === 'ABCD' && row === 1 && col === 0 ? 'S' : null,
    semantics: semanticsMap[component],
    points: scalarPointsFromNetwork(dataset, row, col, component),
  };
}

export function convertNetworkDataset(dataset: NetworkDataset, parameterFamily: Extract<NetworkParameterFamily, 'Y' | 'Z' | 'ABCD'>): NetworkDataset | null {
  if (dataset.parameterFamily === parameterFamily) {
    return dataset;
  }
  if (dataset.parameterFamily !== 'S' || (parameterFamily === 'ABCD' && dataset.portCount !== 2)) {
    return null;
  }

  const samples = dataset.samples.flatMap((sample) => {
    const matrix = parameterFamily === 'Y' ? convertSMatrixToYMatrix(sample.matrix, dataset.referenceOhms) : parameterFamily === 'Z' ? convertSMatrixToZMatrix(sample.matrix, dataset.referenceOhms) : sToAbcd(sample.matrix, dataset.referenceOhms);
    if (!matrix) {
      return [];
    }
    return [{ freqHz: sample.freqHz, matrix }];
  });

  if (samples.length === 0) return null;
  return {
    ...dataset,
    id: makeDatasetId('network', `${dataset.id}-${parameterFamily.toLowerCase()}`),
    kind: 'derived',
    label: `${dataset.label} ${parameterFamily}`,
    isUniform: dataset.isUniform ?? false,
    provenance: {
      rootDatasetIds: dataset.provenance.rootDatasetIds,
      transformSteps: [
        ...dataset.provenance.transformSteps,
        {
          id: makeDatasetId('transform', `${dataset.id}-${parameterFamily.toLowerCase()}`),
          kind: 'network-conversion',
          label: `Convert ${dataset.parameterFamily} -> ${parameterFamily}`,
          params: { from: dataset.parameterFamily, to: parameterFamily },
          inputDatasetIds: [dataset.id],
        },
      ],
    },
    capabilities: makeDatasetCapabilities('network', { portCount: dataset.portCount }),
    parameterFamily,
    samples,
  };
}

export function convertNetworkDatasetToMixedMode(
  dataset: NetworkDataset,
  config: MixedModeConfig,
): NetworkDataset | null {
  if (dataset.parameterFamily !== 'S' || dataset.basis !== 'single-ended') {
    return null;
  }
  if (!validateMixedModeConfig(config, dataset.portCount)) {
    return null;
  }
  const ports = mixedModePortsFromConfig(config);
  const referenceOhms = computeMixedModeReferenceOhms(ports, dataset.referenceOhms);
  const samples = dataset.samples.flatMap((sample) => {
    const matrix = convertSingleEndedToMixedModeMatrix(sample.matrix, ports, dataset.referenceOhms);
    if (!matrix) return [];
    return [{ freqHz: sample.freqHz, matrix }];
  });
  if (samples.length === 0) return null;
  return {
    ...dataset,
    id: makeDatasetId('network', `${dataset.id}-mm`),
    kind: 'derived',
    label: `${dataset.label} MM`,
    isUniform: dataset.isUniform ?? false,
    provenance: {
      rootDatasetIds: dataset.provenance.rootDatasetIds,
      transformSteps: [
        ...dataset.provenance.transformSteps,
        {
          id: makeDatasetId('transform', `${dataset.id}-mm`),
          kind: 'mixed-mode-conversion',
          label: 'Convert SE -> Mixed-Mode',
          params: { preset: config.preset, pairs: config.pairs, singleEnded: config.singleEnded },
          inputDatasetIds: [dataset.id],
        },
      ],
    },
    capabilities: makeDatasetCapabilities('network', { portCount: dataset.portCount }),
    parameterFamily: 'S',
    basis: 'mixed-mode',
    mixedModePorts: ports,
    referenceOhms,
    samples,
  };
}

export function convertMixedModeDatasetToSingleEnded(dataset: NetworkDataset): NetworkDataset | null {
  if (dataset.parameterFamily !== 'S' || dataset.basis !== 'mixed-mode' || !dataset.mixedModePorts) {
    return null;
  }
  if (!canInvertMixedModeOrder(dataset.mixedModePorts)) {
    return null;
  }
  const ports = dataset.mixedModePorts;
  const referenceOhms = computeSingleEndedReferenceOhmsFromMixedMode(ports, dataset.referenceOhms);
  const samples = dataset.samples.flatMap((sample) => {
    const matrix = convertMixedModeToSingleEndedMatrix(sample.matrix, ports);
    if (!matrix) return [];
    return [{ freqHz: sample.freqHz, matrix }];
  });
  if (samples.length === 0) return null;
  return {
    ...dataset,
    id: makeDatasetId('network', `${dataset.id}-se`),
    kind: 'derived',
    label: `${dataset.label} S`,
    isUniform: dataset.isUniform ?? false,
    provenance: {
      rootDatasetIds: dataset.provenance.rootDatasetIds,
      transformSteps: [
        ...dataset.provenance.transformSteps,
        {
          id: makeDatasetId('transform', `${dataset.id}-se`),
          kind: 'mixed-mode-conversion',
          label: 'Convert Mixed-Mode -> SE',
          params: {},
          inputDatasetIds: [dataset.id],
        },
      ],
    },
    capabilities: makeDatasetCapabilities('network', { portCount: dataset.portCount }),
    parameterFamily: 'S',
    basis: 'single-ended',
    mixedModePorts: undefined,
    referenceOhms,
    samples,
  };
}

export function buildNetworkDerivedScalarTrace(
  dataset: NetworkDataset,
  args: {
    row: number;
    col: number;
    metric: 'group-delay' | 'stability-k' | 'stability-mu1' | 'stability-mu2' | 'stability-muprime';
    label: string;
    legacyTraceName?: string;
    legacyDisplayName?: string;
    instanceKey?: string;
  },
): ScalarDisplayTrace | null {
  const { row, col, metric, label, legacyTraceName, legacyDisplayName, instanceKey } = args;
  let points: ScalarDisplayPoint[] = [];

    if (metric === 'group-delay') {
      const complexPoints = complexPointsFromNetwork(dataset, row, col);
      if (complexPoints.length < 2) {
        return null;
      }
    const phases = complexPoints.map((point) => ({ x: point.x, phase: Math.atan2(point.im, point.re) }));
    const unwrapped: typeof phases = [];
    let offset = 0;
    for (let index = 0; index < phases.length; index += 1) {
      const point = phases[index]!;
      const prev = unwrapped[index - 1];
      if (prev) {
        const delta = point.phase + offset - prev.phase;
        if (delta > Math.PI) offset -= 2 * Math.PI;
        else if (delta < -Math.PI) offset += 2 * Math.PI;
      }
      unwrapped.push({ x: point.x, phase: point.phase + offset });
    }
    points = [];
    for (let index = 1; index < unwrapped.length; index += 1) {
      const left = unwrapped[index - 1]!;
      const right = unwrapped[index]!;
      const dOmega = 2 * Math.PI * (right.x - left.x);
      if (!Number.isFinite(dOmega) || dOmega === 0) {
        continue;
      }
      // A first difference is the delay halfway between its two samples.
      points.push({ x: (left.x + right.x) / 2, y: -(right.phase - left.phase) / dOmega });
    }
  } else {
    points = dataset.samples.flatMap((sample) => {
      const stability = computeTwoPortStability(sample.matrix);
      if (!stability) {
        return [];
      }
      if (metric === 'stability-k') return [{ x: sample.freqHz, y: stability.kFactor }];
      if (metric === 'stability-mu1') return [{ x: sample.freqHz, y: stability.mu1 }];
      if (metric === 'stability-mu2' || metric === 'stability-muprime') return [{ x: sample.freqHz, y: stability.mu2 }];
      return [];
    });
  }

  return {
    id: makeDisplayTraceId('network-derived', `${dataset.id}-${row}-${col}-${metric}${instanceKey ? `-${instanceKey}` : ''}`),
    kind: 'derived-trace',
    label,
    datasetId: dataset.id,
    family: dataset.family,
    isUniform: dataset.isUniform ?? false,
    provenance: {
      parentDatasetId: dataset.id,
      parentDisplayTraceIds: [],
      transformSteps: [metric],
    },
    source: {
      sourceType: 'network-parameter',
      parameterFamily: dataset.parameterFamily,
      basis: dataset.basis,
      row,
      col,
      component: metric,
    },
    supportedViews: ['cartesian'],
    defaultView: 'cartesian',
    compat: {
      legacyTraceName,
      legacyDisplayName,
    },
    valueType: 'scalar',
    xUnit: 'Hz',
    yUnit: metric === 'group-delay' ? 's' : null,
    semantics: metric === 'group-delay' ? 'group-delay' : 'stability',
    points,
  };
}
