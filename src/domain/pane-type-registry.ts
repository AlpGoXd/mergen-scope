import type { Trace } from '../types/trace';
import type { Capability, PaneTypeDefinition, PaneTypeId } from '../types/registry-contract';
import { resolveDataKind } from './data-kind-registry';
import type { PaneRenderMode } from '../types/pane';
import { polarCapability } from './polar';

export interface PaneTypeAdapters {
  /** Supplied by the pane/domain owner so this registry does not duplicate Smith eligibility rules. */
  readonly smithCapability: (trace: Trace) => Capability;
}

function scalarTraceCapability(trace: Trace): Capability {
  const dataKind = resolveDataKind(trace);
  if (!dataKind.allowed) return dataKind;
  return { allowed: true };
}

export function createPaneTypeRegistry(
  adapters: PaneTypeAdapters,
): Readonly<Record<PaneTypeId, PaneTypeDefinition>> {
  return {
    chart: {
      id: 'chart',
      title: 'Chart',
      description: 'Cartesian plot of supported scalar traces.',
      status: 'available', iconKey: 'chart', settings: ['display', 'grid'], renderMode: 'cartesian',
      appliesTo: scalarTraceCapability,
    },
    table: {
      id: 'table',
      title: 'Table',
      description: 'Tabular view of supported scalar traces.',
      status: 'available', iconKey: 'table', settings: ['table'], renderMode: 'table',
      appliesTo: scalarTraceCapability,
    },
    smith: {
      id: 'smith', title: 'Smith', description: 'Reflections (S11, S22 …) as impedance.',
      status: 'available', iconKey: 'smith', settings: ['display', 'smith'], renderMode: 'smith',
      appliesTo: trace => adapters.smithCapability(trace).allowed ? { allowed: true } : { allowed: false, reason: 'Smith shows reflections (S11, S22 …)' },
    },
    polar: {
      id: 'polar', title: 'Polar', description: 'Magnitude against angle.',
      status: 'available', iconKey: 'polar', settings: ['display', 'polar'], renderMode: 'polar',
      appliesTo: polarCapability,
    },
    results: {
      id: 'results', title: 'Results', description: "An analysis card's numbers, live.",
      source: 'analysis', status: 'available', iconKey: 'results', settings: [], renderMode: 'results',
      appliesTo: () => ({ allowed: false, reason: 'Results panes show an analysis card, not traces.' }),
    },
    eye: {
      id: 'eye', source: 'analysis', title: 'Eye', description: 'An eye diagram owned by an analysis card.',
      status: 'available', iconKey: 'eye', settings: [], renderMode: 'eye',
      appliesTo: () => ({ allowed: false, reason: "Traces can't be dropped on an Eye pane." }),
    },
    spectrogram: {
      id: 'spectrogram', title: 'Spectrogram', description: 'Spectrogram: planned, added when a data kind needs it',
      status: 'later', laterReason: 'Needs a spectrum series file', iconKey: 'spectrogram', settings: [], renderMode: null,
      appliesTo: () => ({ allowed: false, reason: 'Planned, not built yet' }),
    },
  };
}

export function paneTypeOfMode(mode: PaneRenderMode): PaneTypeId {
  if (mode === 'cartesian') return 'chart';
  if (mode === 'table') return 'table';
  if (mode === 'polar') return 'polar';
  if (mode === 'eye') return 'eye';
  if (mode === 'results') return 'results';
  return 'smith';
}

export function selectableTypes(registry: Readonly<Record<PaneTypeId, PaneTypeDefinition>>): readonly PaneTypeDefinition[] {
  return Object.values(registry).filter(type => type.status === 'available' && type.source !== 'analysis');
}

export function typeForTrace(
  registry: Readonly<Record<PaneTypeId, PaneTypeDefinition>>, trace: Trace, currentType?: PaneTypeId,
): { readonly type: PaneTypeDefinition | null; readonly reason?: string } {
  const types = selectableTypes(registry);
  const current = types.find(type => type.id === currentType);
  const ordered = current ? [current, ...types.filter(type => type !== current)] : types;
  let reason: string | undefined;
  for (const type of ordered) {
    const capability = type.appliesTo(trace);
    if (capability.allowed) return { type };
    reason ??= capability.reason;
  }
  return { type: null, reason };
}
