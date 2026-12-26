// Pure presentation shaping for Results panes. React-free: reuses card-view.ts formatting.
import type { AnalysisInstance } from '../../types/analysis-instance';
import type { AnalysisOutput } from '../../types/registry-contract';
import type { RefLine } from '../../types/ref-line';
import type { Trace } from '../../types/trace';
import { crossingsCsv, describeInstance, resultsText } from './card-view';
import type { CardNumbersView, CardUnits, CrossingGroupView } from './card-view';
import { formatCrossingValue, significantStep } from './crossing-rows';
import { getAnalysisTool } from './tool-registry';
import type { InstanceResult } from './instances';

export function canShowInResultsPane(toolId: AnalysisInstance['toolId']): boolean {
  return toolId !== 'eye-diagram' && getAnalysisTool(toolId)?.kind === 'measure';
}

export interface ResultsPaneRow {
  readonly label: string;
  readonly value: string;
  readonly note?: string;
  readonly title?: string;
  readonly placeholder?: boolean;
}

export interface ResultsPaneTableColumn {
  readonly id: string;
  readonly title: string;
  readonly align: 'left' | 'right';
}

export interface ResultsPaneTable {
  readonly columns: readonly ResultsPaneTableColumn[];
  readonly rows: readonly (readonly string[])[];
}

export interface ResultsPaneView {
  readonly state: 'results' | 'waiting';
  readonly rows: readonly ResultsPaneRow[];
  readonly table: ResultsPaneTable | null;
  readonly message?: string;
  readonly facts?: string;
  readonly capNote?: string;
  /** What was assumed, or why the values may be wrong. */
  readonly warnings?: readonly string[];
  /** Underlying card view for identical "Copy results" text. */
  readonly cardNumbers: CardNumbersView | null;
  readonly crossings: readonly CrossingGroupView[] | null;
  readonly valueLabel: string;
}

const HEADLINE_LABEL: Readonly<Record<string, string>> = {
  'antenna-far-field': '3 dB beamwidth',
  bandwidth: 'Bandwidth',
  ripple: 'Ripple',
  ip3: 'OIP3',
  'occupied-bandwidth': 'Occupied bandwidth',
  'channel-power': 'Channel power',
  harmonics: 'THD',
};

const FIXED_PLACEHOLDER_LABELS: Readonly<Record<string, readonly string[]>> = {
  bandwidth: ['Bandwidth', 'Reference'],
  'range-stats': ['Maximum', 'Minimum', 'Average', 'Span', 'Samples'],
  ripple: ['Ripple', 'Maximum', 'Minimum', 'Span'],
  'noise-psd': ['Peak density', 'Average', 'Minimum', 'RBW'],
  ip3: ['OIP3', 'OIP3 lower', 'OIP3 upper', 'Delta lower', 'Delta upper'],
  'occupied-bandwidth': ['Occupied bandwidth'],
  'channel-power': ['Channel power'],
  'reciprocity-isolation': ['Worst reciprocity error', 'Average reciprocity error', 'Min reverse isolation (S12)', 'Samples'],
  stability: ['Min K', 'Min μ1', 'Min μ2', '|Δ| min → max', 'Unstable points'],
  waveform: ['Frequency', 'Period', 'Vpp', 'Max', 'Min', 'Mean', 'RMS', 'Rise time', 'Fall time', 'Overshoot', 'Duty cycle'],
  'antenna-far-field': [
    '3 dB beamwidth',
    'Main lobe peak',
    '10 dB beamwidth',
    'First-minimum width',
    'Front-to-back ratio',
    'Opposite-direction gain',
    'Highest secondary lobe',
  ],
  harmonics: ['THD', 'Fundamental', 'THD+N', 'SNR', 'SINAD', 'ENOB', 'SFDR', 'Noise floor'],
};

const X_DIGITS = 6;
const Y_DIGITS = 4;

function formatX(value: number, units: CardUnits): string {
  return formatCrossingValue(value, units.x ?? 'Hz', significantStep(value, X_DIGITS));
}

function formatY(value: number, units: CardUnits): string {
  return formatCrossingValue(value, units.y, significantStep(value, Y_DIGITS));
}

export function placeholderRowsForTool(toolId: string): readonly ResultsPaneRow[] {
  const labels = FIXED_PLACEHOLDER_LABELS[toolId];
  if (!labels) return [];
  return labels.map(label => ({ label, value: '—', placeholder: true }));
}

function tableFromOutputs(
  instance: AnalysisInstance,
  outputs: readonly AnalysisOutput[],
  units: CardUnits,
  crossings: { groups: readonly CrossingGroupView[]; capNote?: string } | null,
  valueLabel: string,
  paneLabel: (paneId: string) => string,
): ResultsPaneTable | null {
  if (crossings) {
    const isLine = instance.toolId === 'line-crossings';
    const columns: ResultsPaneTableColumn[] = isLine
      ? [
          { id: 'pane', title: 'Pane', align: 'left' },
          { id: 'trace', title: 'Trace', align: 'left' },
          { id: 'value', title: valueLabel, align: 'right' },
        ]
      : [
          { id: 'trace', title: 'Trace', align: 'left' },
          { id: 'value', title: valueLabel, align: 'right' },
        ];
    const rows: (readonly string[])[] = [];
    for (const group of crossings.groups) {
      for (const row of group.rows) {
        rows.push(isLine ? [paneLabel(group.paneId), row.traceName, row.value] : [row.traceName, row.value]);
      }
    }
    return { columns, rows };
  }

  const rawTable = outputs.find(output => output.type === 'table');
  if (!rawTable || rawTable.type !== 'table') return null;

  if (instance.toolId === 'peak-table') {
    return {
      columns: [
        { id: 'rank', title: '#', align: 'left' },
        { id: 'x', title: units.x ? `X (${units.x})` : 'X', align: 'right' },
        { id: 'y', title: units.y ? `Y (${units.y})` : 'Y', align: 'right' },
      ],
      rows: rawTable.rows.map(row => [
        String(row[0] ?? ''),
        formatX(Number(row[1]), units),
        formatY(Number(row[2]), units),
      ]),
    };
  }

  return {
    columns: rawTable.columns.map((column, index) => ({
      id: column.id,
      title: column.title,
      align: index === 0 ? 'left' : 'right',
    })),
    rows: rawTable.rows.map(row => row.map(cell => (cell === null || cell === undefined ? '—' : String(cell)))),
  };
}

export interface ResultsPaneDescribeOptions {
  readonly paneOrder?: readonly string[];
  readonly paneId?: string;
  readonly traceName?: string;
  readonly lineType?: 'v' | 'h';
  readonly paneLabel?: (paneId: string) => string;
}

/** Shape an analysis instance + cached result into the rows/table a Results pane renders. */
export function buildResultsPaneView(
  instance: AnalysisInstance,
  result: InstanceResult,
  units: CardUnits,
  options: ResultsPaneDescribeOptions = {},
): ResultsPaneView {
  const described = describeInstance(instance, result, units, {
    paneOrder: options.paneOrder,
    paneId: options.paneId,
    traceName: options.traceName,
    lineType: options.lineType,
  });

  if (result.reason) {
    return {
      state: 'waiting',
      rows: placeholderRowsForTool(instance.toolId),
      table: null,
      message: result.reason,
      cardNumbers: null,
      crossings: null,
      valueLabel: described.valueLabel,
    };
  }

  const paneLabel = options.paneLabel ?? ((id: string) => id);
  const outputs = result.outputs ?? [];
  const table = tableFromOutputs(instance, outputs, units, described.crossings, described.valueLabel, paneLabel);

  // Peak table renders as a structured table rather than flattened key-value rows.
  const rows: ResultsPaneRow[] = [];
  if (described.numbers && instance.toolId !== 'peak-table') {
    if (described.numbers.result) {
      const headline = described.numbers.result;
      const value = headline.unit ? `${headline.value} ${headline.unit}` : headline.value;
      rows.push({
        label: HEADLINE_LABEL[instance.toolId] ?? 'Result',
        value,
        ...(headline.note ? { note: headline.note, title: headline.note } : {}),
      });
    }
    for (const row of described.numbers.rows) {
      rows.push({
        label: row.label,
        value: row.value,
        ...(row.title ? { title: row.title } : {}),
      });
    }
  }

  const hasContent = rows.length > 0 || (table !== null && table.rows.length > 0);
  if (!hasContent) {
    return {
      state: 'waiting',
      rows: placeholderRowsForTool(instance.toolId),
      table: null,
      message: described.message ?? 'Nothing to measure on this trace.',
      cardNumbers: described.numbers,
      crossings: described.crossings?.groups ?? null,
      valueLabel: described.valueLabel,
    };
  }

  return {
    state: 'results',
    rows,
    table,
    ...(described.numbers?.facts ? { facts: described.numbers.facts } : {}),
    ...(described.numbers?.warnings ? { warnings: described.numbers.warnings } : {}),
    ...(described.crossings?.capNote ? { capNote: described.crossings.capNote } : {}),
    cardNumbers: described.numbers,
    crossings: described.crossings?.groups ?? null,
    valueLabel: described.valueLabel,
  };
}

const NO_SOURCE_PICKER = new Set(['line-crossings', 'reciprocity-isolation', 'stability', 'ip3']);

/** Card title, matching AnalysisInstanceCard.tsx. */
export function analysisCardTitle(instance: AnalysisInstance, line?: RefLine): string {
  if (instance.toolId === 'line-crossings') {
    return `${line?.label ?? (line?.type === 'h' ? 'H' : 'V')} crossings`;
  }
  if (instance.toolId === 'crossings') return 'Threshold crossings';
  return getAnalysisTool(instance.toolId)?.meta.title ?? instance.toolId;
}

/** Card source caption, matching AnalysisInstanceCard.tsx. */
export function analysisCardSourceText(
  instance: AnalysisInstance,
  source: Trace | undefined,
  firstPaneName: string | undefined,
  targetTrace: Trace | undefined,
  line: RefLine | undefined,
  units: CardUnits,
): string {
  if (instance.toolId === 'line-crossings') {
    const lineValue = line
      ? formatCrossingValue(line.value, line.type === 'v' ? units.x : units.y, significantStep(line.value, 6))
      : '';
    return `${line?.label ?? ''} · ${lineValue}`.trim();
  }
  if (source) {
    return [source.dn || source.name, source.file, firstPaneName ?? null].filter(Boolean).join(' · ');
  }
  if (targetTrace && NO_SOURCE_PICKER.has(instance.toolId)) {
    return [targetTrace.dn || targetTrace.name, targetTrace.file].filter(Boolean).join(' · ');
  }
  return 'No trace selected';
}

function escapeCsvCell(cell: string): string {
  return /[",\n\r]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

/** Copy-on-Ctrl+C TSV representation (label, value; tables with header). */
export function formatResultsTsv(view: ResultsPaneView): string {
  const lines: string[] = [];
  for (const row of view.rows) {
    lines.push(`${row.label}\t${row.value}`);
  }
  if (view.table) {
    if (lines.length > 0) lines.push('');
    lines.push(view.table.columns.map(col => col.title).join('\t'));
    for (const row of view.table.rows) {
      lines.push(row.join('\t'));
    }
  }
  for (const text of view.warnings ?? []) lines.push(`Warning\t${text}`);
  return lines.join('\n');
}

/** CSV export representation of a Results pane. */
export function formatResultsCsv(view: ResultsPaneView): string {
  const lines: string[] = [];
  if (view.rows.length > 0) {
    lines.push('Metric,Value');
    for (const row of view.rows) {
      lines.push(`${escapeCsvCell(row.label)},${escapeCsvCell(row.value)}`);
    }
  }
  if (view.table) {
    if (lines.length > 0) lines.push('');
    lines.push(view.table.columns.map(col => escapeCsvCell(col.title)).join(','));
    for (const row of view.table.rows) {
      lines.push(row.map(escapeCsvCell).join(','));
    }
  }
  for (const text of view.warnings ?? []) lines.push(`Warning,${escapeCsvCell(text)}`);
  return lines.join('\n');
}

/** Card-matching "Copy results" text for the pane menu. */
export function formatResultsMenuCopy(
  title: string,
  view: ResultsPaneView,
  paneLabel: (paneId: string) => string,
): string {
  if (view.crossings) {
    return crossingsCsv(view.crossings, paneLabel, view.valueLabel);
  }
  return resultsText(title, view.cardNumbers);
}
