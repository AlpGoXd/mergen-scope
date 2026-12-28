import type {
  FormSchema, ModeDefinition, ModeToolbarGroup, PresetDefinition, PresetMarker, PresetPane, PresetTrace,
} from '../types/plugin';
import { dataList, dataRecord } from './plugin-data-fields';

function invalid(message: string): never {
  throw new Error(message);
}

function record(value: unknown, label: string, fields?: readonly string[]): Record<string, unknown> {
  const data = dataRecord(value);
  if (!data) return invalid(`${label} must be an object.`);
  const unknown = fields && Object.keys(data).find(key => !fields.includes(key));
  if (unknown !== undefined) return invalid(`Unknown ${label} field "${unknown.slice(0, 64)}".`);
  return data;
}

function title(value: unknown, label: string, max = 60): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    return invalid(`${label} must contain 1 to ${max} characters.`);
  }
  return value;
}

function integer(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    return invalid(`${label} must be an integer from ${min} to ${max}.`);
  }
  return value;
}

function number(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return invalid(`${label} must be finite.`);
  return value;
}

function list(value: unknown, max: number, label: string): unknown[] {
  return dataList(value, max) ?? invalid(`${label} must be a list of at most ${max} items.`);
}

function distinct<T>(values: T[], label: string): T[] {
  if (new Set(values).size !== values.length) return invalid(`${label} must be distinct.`);
  return values;
}

const inputKeys = {
  frequency: ['defaultValue', 'min', 'max'],
  number: ['defaultValue', 'min', 'max', 'step', 'unit', 'integer'],
  choice: ['defaultValue', 'options'],
  boolean: ['defaultValue'],
  text: ['defaultValue', 'maxLength'],
  section: [],
} as const;

type ValidateInputs = (value: unknown, label: string) => FormSchema;

function cleanInputs(value: unknown, validate: ValidateInputs): FormSchema {
  const inputs = record(value, 'inputs');
  if (Object.keys(inputs).length > 12) return invalid('A preset may have at most 12 inputs.');
  for (const [id, value] of Object.entries(inputs)) {
    const field = record(value, `input "${id}"`);
    const kind = field.kind as keyof typeof inputKeys;
    if (typeof kind !== 'string' || !Object.hasOwn(inputKeys, kind)) return invalid(`Unsupported preset input kind for "${id}".`);
    record(field, `input "${id}"`, ['kind', 'title', 'help', 'shownWhen', ...inputKeys[kind]]);
    if (field.shownWhen !== undefined) record(field.shownWhen, 'shownWhen', ['field', 'values']);
  }
  return validate(inputs, 'preset inputs');
}

export function cleanPreset(
  raw: Record<string, unknown>, id: string, validate: ValidateInputs, analysisIds: readonly string[] = [],
): PresetDefinition {
  const preset = record(raw, 'preset', ['id', 'name', 'description', 'inputs', 'requires', 'layout', 'markers', 'analyses']);
  const name = title(preset.name, 'Name');
  const description = title(preset.description, 'Description', 200);
  const inputs = preset.inputs === undefined ? undefined : cleanInputs(preset.inputs, validate);
  const requires = Object.create(null) as Record<string, PresetTrace>;
  const slots = record(preset.requires, 'requires');
  if (Object.keys(slots).length > 16) return invalid('A preset may require at most 16 traces.');
  for (const [slot, value] of Object.entries(slots)) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(slot)) return invalid('Invalid required trace ID.');
    const { kind, parameter } = record(value, 'trace requirement', ['kind', 'parameter']);
    if (kind === 'network' && typeof parameter === 'string' && /^S(?:[1-9]{2}|[1-9]\d?, ?[1-9]\d?)$/.test(parameter)) {
      requires[slot] = { kind, parameter };
    } else if ((kind === 'spectrum' || kind === 'waveform') && parameter === undefined) {
      requires[slot] = { kind };
    } else return invalid(`Invalid trace requirement "${slot}".`);
  }
  const traceSlot = (value: unknown): string => {
    if (typeof value !== 'string' || !Object.hasOwn(requires, value)) return invalid('Trace must name a slot in requires.');
    return value;
  };
  const layout = record(preset.layout, 'layout', ['grid', 'panes']);
  const grid = record(layout.grid, 'grid', ['rows', 'cols']);
  const rows = integer(grid.rows, 1, 4, 'Rows');
  const cols = integer(grid.cols, 1, 4, 'Columns');
  const occupied = new Set<string>();
  const panes = list(layout.panes, rows * cols, 'Panes').map((value): PresetPane => {
    const { cell, span, type, traces, view, y } = record(value, 'pane', ['cell', 'span', 'type', 'traces', 'view', 'y']);
    const position = list(cell, 2, 'Pane cell');
    const r = integer(position[0], 0, rows - 1, 'Cell row');
    const c = integer(position[1], 0, cols - 1, 'Cell column');
    const size = span === undefined ? [1, 1] : list(span, 2, 'Pane span');
    const height = integer(size[0], 1, rows - r, 'Pane span rows');
    const width = integer(size[1], 1, cols - c, 'Pane span columns');
    for (let row = r; row < r + height; row++) {
      for (let col = c; col < c + width; col++) {
        const key = `${row},${col}`;
        if (occupied.has(key)) return invalid('Preset panes must not overlap.');
        occupied.add(key);
      }
    }
    if (type !== 'chart' && type !== 'table' && type !== 'smith' && type !== 'smith-inverted' && type !== 'polar') {
      return invalid('Unsupported preset pane type.');
    }
    const refs = distinct(list(traces, 16, 'Pane traces').map(traceSlot), 'Pane traces');
    if (view !== undefined && (view !== 'swr' || type !== 'chart' || refs.some(ref => {
      const entry = requires[ref];
      if (entry?.kind !== 'network') return true;
      const [row, col] = networkParameterPorts(entry.parameter);
      return row !== col;
    }))) return invalid('The swr view needs a chart with reflection trace slots.');
    const base: PresetPane = { cell: [r, c], type, traces: refs, ...(view ? { view } : {}),
      ...(span === undefined ? {} : { span: [height, width] }) };
    if (y === undefined) return base;
    const range = record(y, 'Y range', ['min', 'max', 'scale']);
    const min = number(range.min, 'Y minimum');
    const max = number(range.max, 'Y maximum');
    if (type !== 'chart' || range.scale !== 'fixed' || min >= max) return invalid('Fixed Y range needs a chart and min below max.');
    return { ...base, y: { min, max, scale: 'fixed' } };
  });
  if (!panes.length) return invalid('A preset needs at least one pane.');
  const markers = preset.markers === undefined ? undefined : list(preset.markers, 24, 'Markers').map((value): PresetMarker => {
    const { trace, at, snap, label } = record(value, 'marker', ['trace', 'at', 'snap', 'label']);
    if (snap !== undefined && snap !== 'nearest-sample') return invalid('Unsupported marker snap.');
    const base = { trace: traceSlot(trace), label: title(label, 'Marker label'), ...(snap === 'nearest-sample' ? { snap } as const : {}) };
    if (at === 'min' || at === 'max') return { ...base, at };
    if (typeof at === 'number') return { ...base, at: number(at, 'Marker position') };
    const { input } = record(at, 'marker position', ['input']);
    const field = typeof input === 'string' && inputs && Object.hasOwn(inputs, input) ? inputs[input] : undefined;
    if (typeof input !== 'string' || (field?.kind !== 'number' && field?.kind !== 'frequency')) {
      return invalid('Marker position must name a number or frequency input.');
    }
    return { ...base, at: { input } };
  });
  if (markers) distinct(markers.map(marker => marker.label), 'Marker labels');
  const analyses = preset.analyses === undefined ? undefined : list(preset.analyses, 4, 'Analyses').map(value => {
    const { analysis, trace } = record(value, 'analysis', ['analysis', 'trace']);
    if (typeof analysis !== 'string' || !analysisIds.includes(analysis)) return invalid('Preset analysis must name an analysis in this plugin.');
    return { analysis, trace: traceSlot(trace) };
  });
  return { id, name, description, ...(inputs ? { inputs } : {}), requires, layout: { grid: { rows, cols }, panes },
    ...(markers ? { markers } : {}), ...(analyses ? { analyses } : {}) };
}

export function networkParameterPorts(parameter: string): readonly [number, number] {
  const ports = parameter.slice(1);
  const [row, col] = ports.includes(',') ? ports.split(',') : ports.split('');
  return [Number(row) - 1, Number(col) - 1];
}

const toolbarGroups: readonly ModeToolbarGroup[] = ['markers', 'search', 'pane', 'zoom', 'fit', 'connect'];

export function cleanMode(
  raw: Record<string, unknown>, id: string, presets: readonly PresetDefinition[], validate: ValidateInputs,
): ModeDefinition {
  const mode = record(raw, 'mode', ['id', 'name', 'show', 'preset', 'guide']);
  const name = title(mode.name, 'Name');
  const preset = presets.find(item => item.id === mode.preset);
  if (!preset) return invalid('Mode must name a preset in this plugin.');
  const { sidebar, rightPanel, footer, toolbar } = record(mode.show, 'show', ['sidebar', 'rightPanel', 'footer', 'toolbar']);
  if (typeof sidebar !== 'boolean' || typeof rightPanel !== 'boolean' || typeof footer !== 'boolean') {
    return invalid('Sidebar, rightPanel and footer must each be true or false.');
  }
  const groups = distinct(list(toolbar, toolbarGroups.length, 'Toolbar groups').map(value =>
    toolbarGroups.find(group => value === group) ?? invalid('Unknown toolbar group.')), 'Toolbar groups');
  const guide = record(mode.guide, 'guide', ['title', 'fields', 'readouts']);
  const fields = guide.fields === undefined ? undefined : cleanInputs(guide.fields, validate);
  for (const [key, field] of Object.entries(fields ?? {})) {
    const input = preset.inputs && Object.hasOwn(preset.inputs, key) ? preset.inputs[key] : undefined;
    if (!input || JSON.stringify(input) !== JSON.stringify(field)) return invalid(`Guide field "${key}" must match a preset input.`);
  }
  const readouts = distinct(list(guide.readouts, 12, 'Guide readouts').map(label => {
    if (typeof label !== 'string' || !preset.markers?.some(marker => marker.label === label)) {
      return invalid('Guide readout must name a marker label in the preset.');
    }
    return label;
  }), 'Guide readouts');
  return { id, name, show: { sidebar, rightPanel, footer, toolbar: groups }, preset: preset.id,
    guide: { title: title(guide.title, 'Guide title'), ...(fields ? { fields } : {}), readouts } };
}
