// One analysis instance rendered with the Analysis kit (AC-3): generic over the registry tool.
// The tool's params become the generated form, its outputs become key/value rows, a headline result,
// crossings, or a created trace row. All formatting comes from domain/analysis/card-view.ts.
import { useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import './kit/analysis.css';
import './peak-rows.css';
import { AnalysisCard, CardMsg, CreateRow, CrossingsList, KeyValues, Params, Result, Results } from './kit/Analysis';
import type { AnalysisCardProps } from './kit/types';
import type { ParamField } from './kit/types';
import { EyeDiagramSettings } from './EyeDiagramSettings';
import type { CardOption, EyeSetupSection } from './EyeDiagramSettings';
import { EyeDiagramResults } from './EyeDiagramResults';
import { EyeCardTabs, EyeKeyStrip } from './EyeCardTabs';
import { EqualizerSettings } from './EqualizerSettings';
import { EyePaneChoice, useEyePanePlacement } from './EyePaneChoice';
import { Menu as KitMenu } from '../left-panel/Menu';
import { PopoverAt } from '../shared/Controls';
import { CaretDownIcon, CheckIcon, CloseIcon } from '../shared/Icons';
import { isDensityUnit, knownKind } from '../../domain/analysis/assumed-units';
import { isLogUnit } from '../../domain/units';
import { useAnalysisContext } from '../../hooks/use-analysis-context';
import { eyeResultOf, useCachedAnalysisResult } from '../../hooks/use-analysis-cache';
import { useTraceActions } from '../../hooks/use-trace-actions';
import { autoPickIp3 } from '../../domain/analysis/ip3-auto';
import { useAnalysisDispatch, useAnalysisState } from '../../stores/analysis-store';
import { useOptionalAggregateWorkspace } from '../../stores/aggregate-workspace-store';
import { usePaneDispatch, usePaneLimit } from '../../stores/pane-store';
import { useTraceDispatch, useTraceState } from '../../stores/trace-store';
import { useUiDispatch, useUiState } from '../../stores/ui-store';
import { useMarkerDispatch } from '../../stores/marker-store';
import { getAnalysisTool, toolAppliesTo } from '../../domain/analysis/tool-registry';
import { xAssumption } from '../../domain/analysis/x-rules';
import { autoOutputName, eyeCardNames, namedTraceOutputs } from '../../domain/analysis/instances';
import { appendPaneSlot, gridLimitMessage } from '../../domain/pane-grid';
import { DEFAULT_FILL, describeStimulus, mathRefusal, resolvePoints } from '../../domain/analysis/trace-math-align';
import { analysisOutputIds } from '../../domain/analysis/instances';
import { UNIT_CHOICES } from '../../domain/trace-units';
import type { UnitAxis } from '../../domain/trace-units';
import { crossingsCsv, describeInstance, resultsText, traceMathAdvice } from '../../domain/analysis/card-view';
import type { CardUnits } from '../../domain/analysis/card-view';
import { analysisCardTitle } from '../../domain/analysis/results-pane-view';
import { newResultsPaneOutcome, resultsPaneTargetOutcome } from '../../domain/results-pane-targets';
import { getLastKnownAnalysisCardTitle } from '../panes/ResultsPaneContainer';
import { formatCrossingValue, significantStep } from '../../domain/analysis/crossing-rows';
import { oklchHue } from '../../domain/color-hue';
import { describeEyeCard, eyeKeyNumbers, eyeKeySummary, eyeResultsText } from '../../domain/analysis/eye/card-view';
import { sourceVisiblePaneId } from '../../domain/analysis/tools/shared';
import { eyeDiagramTool } from '../../domain/analysis/tools/eye-diagram';
import { parseEngInput } from '../../domain/units';
import { paneName } from '../../domain/line-view';
import { Select } from '../shared/Controls';
import { Btn } from '../shared/Btn';
import type { AnalysisInstance, EyeResultGroupId } from '../../types/analysis-instance';
import type { AnalysisTool, ParameterField, ParameterSchema, ParameterValue } from '../../types/registry-contract';
import type { Trace } from '../../types/trace';
import type { TraceMathOp } from '../../domain/trace-math-units';

const NO_SOURCE_PICKER = new Set(['line-crossings', 'reciprocity-isolation', 'stability', 'ip3']);
const SEGMENT_LABELS: Record<string, string> = {
  visible: 'Visible',
  all: 'All',
  add: '+',
  subtract: '−',
  multiply: '×',
  divide: '÷',
  gaussian: 'Gaussian',
  flattop: 'Flat top',
  fivepole: 'Five-pole',
  dbv: 'dBV',
  v: 'V',
  dbm: 'dBm 50 Ω',
  auto: 'Auto'
};
const LABELS: Record<string, string> = {
  'moving-average': 'Moving average', 'median-filter': 'Median filter', 'savitzky-golay': 'Savitzky–Golay', none: 'None',
  hann: 'Hann', rectangular: 'Rectangular', hamming: 'Hamming', blackman: 'Blackman', 'blackman-harris': 'Blackman-Harris',
  nuttall: 'Nuttall', 'blackman-nuttall': 'Blackman-Nuttall', kaiser: 'Kaiser', tukey: 'Tukey', chebyshev: 'Dolph-Chebyshev',
  dbmv: 'dBmV', dbuv: 'dBµV', dbvhz: 'dBV/Hz', vrthz: 'V/√Hz', dbmhz: 'dBm/Hz',
  off: 'Off', dc: 'DC', avg4: '4', avg16: '16', avg64: '64', max: 'Max hold',
  h5: 'H2–H5', h10: 'H2–H10', near: 'Near',
  db: 'dB', volts: 'V or A', watts: 'W', shown: 'dB values', power: 'Power',
};

const labelOf = (value: string): string => ({
  a: "A's",
  b: "B's",
  both: 'Both',
  linear: 'Linear',
  cubic: 'Cubic',
  nearest: 'Nearest',
  previous: 'Previous',
  next: 'Next',
  sinc: 'Sinc',
  '': 'Choose…'
} as Record<string, string>)[value]
  ?? SEGMENT_LABELS[value]
  ?? LABELS[value]
  ?? value;
const traceLabel = (trace: Trace): string => trace.dn || trace.name;

interface SelectState { anchor: HTMLElement; title: string; options: CardOption[]; value: string; onPick: (value: string) => void }

export function AnalysisInstanceCard({ instance, dropTarget, dragHandle }: { instance: AnalysisInstance } & Pick<AnalysisCardProps, 'dropTarget' | 'dragHandle'>) {
  const ctx = useAnalysisContext();
  const analysisDispatch = useAnalysisDispatch();
  const { analyses, highlightedPeak } = useAnalysisState();
  const analysisCount = analyses.length;
  const markerDispatch = useMarkerDispatch();
  const uiDispatch = useUiDispatch();
  const aggregate = useOptionalAggregateWorkspace();
  const paneDispatch = usePaneDispatch();
  const { maxGrid } = usePaneLimit();
  const { derivedTraces } = useTraceState();
  const traceDispatch = useTraceDispatch();
  const { selectTrace } = useTraceActions();
  const [editingOutput, setEditingOutput] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [select, setSelect] = useState<SelectState | null>(null);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [menuPoint, setMenuPoint] = useState<{ x: number; y: number }>();
  const [menuView, setMenuView] = useState<'main' | 'show-in' | 'create-trace'>('main');
  const [outputMenu, setOutputMenu] = useState<{ traceId: string; anchor: HTMLButtonElement } | null>(null);
  const [ip3Note, setIp3Note] = useState<string | null>(null);
  const [invalidKey, setInvalidKey] = useState<string | null>(null);
  const [currentRow, setCurrentRow] = useState<string | null>(null);
  const [eyePaneChoice, setEyePaneChoice] = useState<string | null>(null);
  const [eyePaneAnchor, setEyePaneAnchor] = useState<HTMLElement | null>(null);
  const [openedMaskGroup, setOpenedMaskGroup] = useState(false);
  const [eyeSetupOpen, setEyeSetupOpen] = useState<readonly EyeSetupSection[]>(['signal']);

  const tool = getAnalysisTool(instance.toolId) as unknown as AnalysisTool<ParameterSchema> | undefined;
  const source = instance.source.traceId ? ctx.traceById.get(instance.source.traceId) : undefined;
  const { theme } = useUiState();
  const isEye = instance.toolId === 'eye-diagram';
  const isEqualizer = instance.toolId === 'equalizer';
  const eyeNames = useMemo(() => eyeCardNames(analyses), [analyses]);
  const eyePlacement = useEyePanePlacement(instance.id, isEye && !instance.ownedPaneId);
  const eyeHue = isEye && source ? oklchHue(ctx.resolveTraceColor(source, 'palette-a')) ?? 0 : 0;
  const second = instance.source.secondTraceId ? ctx.traceById.get(instance.source.secondTraceId) : undefined;
  const line = instance.source.lineId != null ? ctx.refLines.find(item => item.id === instance.source.lineId) : undefined;
  // A Math tool that also reads values (FFT) keeps computing after it has made its trace.
  const hasNumbers = tool?.outputs.some(item => item.type === 'numbers') ?? false;
  const needsCompute = tool?.kind === 'measure' || (tool?.kind === 'math' && (!instance.outputTraceId || hasNumbers));
  const { result, stale } = useCachedAnalysisResult(instance, ctx.inputs, ctx.traceById, needsCompute);
  const units: CardUnits = { x: source?.units.x ?? ctx.targetTrace?.units.x ?? 'Hz', y: source?.units.y ?? ctx.targetTrace?.units.y };
  const paneTitle = (paneId: string): string => paneName(ctx.panes, paneId);
  const paneBadge = (paneId: string): string => `P${ctx.panes.findIndex(pane => pane.id === paneId) + 1}`;
  const hueOf = (traceName: string): number => {
    const trace = ctx.allKnownTraces.find(item => item.name === traceName);
    return trace ? oklchHue(ctx.resolveTraceColor(trace)) ?? 270 : 270;
  };

  if (!tool) return null;
  const isLine = instance.toolId === 'line-crossings';
  const hasOverlay = !isEye && tool.outputs.some(item => item.type === 'overlay' || item.type === 'shapes');
  const title = isLine ? `${line?.label ?? (line?.type === 'h' ? 'H' : 'V')} crossings` : instance.toolId === 'crossings' ? 'Threshold crossings' : eyeNames.get(instance.id) ?? tool.meta.title;
  const lineValue = line ? formatCrossingValue(line.value, line.type === 'v' ? units.x : units.y, significantStep(line.value, 6)) : '';
  const firstPane = source ? ctx.tracePaneMap[source.name]?.[0] : undefined;
  const eyeSourcePaneId = isEye && source ? sourceVisiblePaneId(ctx.inputs, source) ?? firstPane : undefined;
  const eyeSourcePane = eyeSourcePaneId ? `Pane ${ctx.panes.findIndex(pane => pane.id === eyeSourcePaneId) + 1}` : undefined;
  const eyeResult = isEye ? eyeResultOf(result) : undefined;
  const eyeGroups = isEye ? describeEyeCard(eyeResult, source?.units.y ?? 'V',
    String(instance.params['levels'] ?? 'auto'), String(instance.params['customLevels'] ?? ''), instance.params['mask'], instance.params['userMask']) : [];
  const { newEyePlan, choices: eyeChoices, showEye } = eyePlacement;
  const replacementId = eyeChoices.find(choice => choice.allowed && choice.id === eyePaneChoice)?.id
    ?? eyeChoices.find(choice => choice.allowed)?.id;
  const sourceText = isLine
    ? `${line?.label ?? ''} · ${lineValue}`
    : source
      ? isEye ? traceLabel(source) : [traceLabel(source), source.file, firstPane ? paneTitle(firstPane) : null].filter(Boolean).join(' · ')
      : ctx.target.trace && NO_SOURCE_PICKER.has(instance.toolId)
        ? [ctx.target.traceLabel, ctx.target.trace.file].filter(Boolean).join(' · ')
        : 'No trace selected';

  const traceOptions = ctx.visibleTraces.map(trace => {
    const capability = isEye ? toolAppliesTo(tool, trace) : null;
    // A refusal with a way out stays pickable: the card then offers the fix.
    return { value: trace.id, label: traceLabel(trace), disabledReason: capability && !capability.allowed && !capability.fix ? capability.reason : undefined };
  });
  const openSelect = (
    anchor: HTMLElement,
    label: string,
    options: SelectState['options'],
    value: string,
    onPick: (value: string) => void
  ) => {
    if (select?.anchor === anchor) {
      setSelect(null);
      anchor.focus({ preventScroll: true });
    } else {
      setSelect({ anchor, title: label, options, value, onPick });
    }
  };
  const setSource = (patch: Partial<AnalysisInstance['source']>) => analysisDispatch({ type: 'SET_ANALYSIS_SOURCE', payload: { id: instance.id, source: { ...instance.source, ...patch } } });
  const setParams = (patch: AnalysisInstance['params']) => analysisDispatch({ type: 'SET_ANALYSIS_PARAMS', payload: { id: instance.id, params: patch } });
  const setParam = (key: string, value: ParameterValue) => setParams({ [key]: value });
  const berField = eyeDiagramTool.params.targetBer;
  const targetBer = String(instance.params['targetBer'] ?? berField.defaultValue);
  const eyeNumbers = isEye ? eyeKeyNumbers(eyeResult, source?.units.y ?? 'V', targetBer,
    String(instance.params['levels'] ?? 'auto'), String(instance.params['customLevels'] ?? '')) : [];
  // A card whose groups were never toggled starts with every group closed (the key numbers strip shows the main values).
  const savedClosedEyeGroups = instance.closedEyeGroups ?? eyeGroups.map(group => group.id);
  const maskStartsClosed = (instance.params['mask'] ?? 'none') === 'none' && !openedMaskGroup;
  const closedEyeGroups = maskStartsClosed && !savedClosedEyeGroups.includes('mask')
    ? [...savedClosedEyeGroups, 'mask' as const] : savedClosedEyeGroups;
  const setClosedEyeGroups = (groups: readonly EyeResultGroupId[]) => {
    setOpenedMaskGroup(!groups.includes('mask'));
    analysisDispatch({ type: 'SET_CLOSED_EYE_GROUPS', payload: { id: instance.id, groups } });
  };
  const renameEye = (name: string) => analysisDispatch({ type: 'SET_EYE_CARD_NAME', payload: { id: instance.id, name } });

  const unitFor = (key: string): string | undefined => {
    if (key === 'level' || key === 'offset') return units.y ?? undefined;
    return tool.parameterUnits?.[key];
  };
  const commitNumber = (key: string, field: ParameterField & { kind: 'number' }, text: string) => {
    const unit = unitFor(key);
    const plain = Number(text.trim().replace('−', '-'));
    const parsed = unit ? parseEngInput(text, { baseUnit: unit }) : null;
    const value = parsed?.ok ? parsed.value : plain;
    const inRange = Number.isFinite(value) && (!field.integer || Number.isInteger(value))
      && (field.min === undefined || value >= field.min) && (field.max === undefined || value <= field.max);
    if (!inRange) { setInvalidKey(key); return; }
    setInvalidKey(null);
    if (value !== instance.params[key]) setParam(key, value);
  };

  const fields: ParamField[] = [];
  const stimulus = instance.toolId === 'trace-math' && source && second ? describeStimulus(source, second) : null;
  const traceField: ParamField = {
    id: 'source',
    label: instance.toolId === 'trace-math' ? 'Trace A' : 'Trace',
    control: {
      type: 'select',
      value: source ? traceLabel(source) : 'Pick a trace',
      ...(source ? { hue: hueOf(source.name) } : {}),
      onOpen: anchor => openSelect(anchor, 'Trace', traceOptions, source?.id ?? '', value => setSource({ traceId: value })),
    },
  };
  if (!NO_SOURCE_PICKER.has(instance.toolId)) {
    fields.push(traceField);
  }
  if (instance.toolId === 'trace-math') {
    fields.push(
      {
        id: 'second',
        label: 'Trace B',
        control: {
          type: 'select',
          value: second ? traceLabel(second) : 'Pick a trace',
          ...(second ? { hue: hueOf(second.name) } : {}),
          onOpen: anchor => openSelect(anchor, 'Trace B', traceOptions, second?.id ?? '', value => setSource({ secondTraceId: value }))
        }
      }
    );
  }
  for (const [key, field] of Object.entries(isEye || isEqualizer ? {} : tool.params)) {
    // A setting of one choice only (Kaiser β, Impedance for dBm …) shows while that choice is picked.
    if (field.shownWhen) {
      const owner = tool.params[field.shownWhen.key];
      const current = String(instance.params[field.shownWhen.key] ?? owner?.defaultValue ?? '');
      if (!field.shownWhen.values.includes(current)) continue;
    }
    if (instance.toolId === 'trace-math' && (key === 'points' || key === 'fill')) {
      if (!stimulus || stimulus.identical || stimulus.domainMismatch || !stimulus.overlap || field.kind !== 'choice') continue;
      // A card saved without a choice computes with the default, so it shows that one.
      const value = key === 'points' && source && second
        ? resolvePoints(source, second, instance.params[key])
        : String(instance.params[key] || DEFAULT_FILL);
      fields.push(
        {
          id: key,
          label: field.title,
          control: {
            type: 'select',
            value: labelOf(value),
            onOpen: anchor => openSelect(
              anchor,
              field.title,
              field.options.filter(option => option !== '').map(option => ({ value: option, label: labelOf(option) })),
              value,
              next => setParam(key, next)
            )
          }
        }
      );
      continue;
    }
    if (instance.toolId === 'smooth' && ((key === 'window' && instance.params['method'] === 'none') || (key === 'sgOrder' && instance.params['method'] !== 'savitzky-golay'))) continue;
    // "Y is" only when the unit does not say; the dB average choice only on a dB trace.
    if ((key === 'scale' && instance.toolId === 'bandwidth') || key === 'levels') {
      if ((instance.params[key] ?? 'auto') === 'auto' && knownKind(source?.units.y) !== null) continue;
    }
    if (key === 'average' && !isLogUnit(source?.units.y)) continue;
    if (key === 'rbwHz' && instance.toolId === 'channel-power' && isDensityUnit(source?.units.y)) continue;
    const current = instance.params[key];
    if (field.kind === 'number') {
      const unit = unitFor(key);
      fields.push(
        {
          id: key,
          label: field.title,
          control: {
            type: 'number',
            value: String(current ?? field.defaultValue),
            // Noise PSD: an empty RBW means "the one in the file header".
            ...(key === 'rbwHz' ? {
              ...(current ? {} : { value: '' }),
              placeholder: source?.rbwHz !== undefined ? `${formatCrossingValue(source.rbwHz, 'Hz', significantStep(source.rbwHz, 4))} (file)` : 'Assumed',
              title: 'Resolution bandwidth used for the measurement. Leave empty to use the file header.',
            } : {}),
            ...(unit ? { unit } : {}),
            invalid: invalidKey === key,
            onCommit: text => commitNumber(key, field, text)
          }
        }
      );
    } else if (field.kind === 'choice') {
      const value = String(current ?? field.defaultValue);
      const pointsUsed = key === 'points' ? result.outputs?.find(item => item.type === 'numbers') : undefined;
      if (pointsUsed?.type === 'numbers' && value === 'auto' && Number.isFinite(pointsUsed.values['points'])) {
        fields.push(
          {
            id: key,
            label: field.title,
            control: {
              type: 'select',
              value: `Auto · ${pointsUsed.values['points']}`,
              title: 'Largest power of two that fits the samples in range',
              onOpen: anchor => openSelect(
                anchor,
                field.title,
                field.options.map(option => ({ value: option, label: labelOf(option) })),
                value,
                next => setParam(key, next)
              )
            }
          }
        );
        continue;
      }
      if (field.options.length <= 4 && field.options.every(option => labelOf(option).length <= 9)) {
        fields.push(
          {
            id: key,
            label: field.title,
            control: {
              type: 'segmented',
              value,
              options: field.options.map(option => ({ value: option, label: labelOf(option) })),
              onChange: next => setParam(key, next)
            }
          }
        );
      } else {
        fields.push(
          {
            id: key,
            label: field.title,
            control: {
              type: 'select',
              value: labelOf(value),
              onOpen: anchor => openSelect(
                anchor,
                field.title,
                field.options.map(option => ({ value: option, label: labelOf(option) })),
                value,
                next => setParam(key, next)
              )
            }
          }
        );
      }
    }
  }

  const view = !isEye && !isEqualizer && (tool.kind === 'measure' || hasNumbers)
    ? describeInstance(
      instance,
      result,
      units,
      {
        paneOrder: ctx.panes.map(pane => pane.id),
        paneId: firstPane ?? ctx.activePaneId ?? 'pane-1',
        traceName: source?.name ?? '',
        ...(line ? { lineType: line.type } : {})
      }
    )
    : null;
  const { numbers = null, crossings = null, valueLabel = 'X' } = view ?? {};
  const shortName = (name: string): string => { const trace = ctx.allKnownTraces.find(item => item.name === name); return trace ? traceLabel(trace) : name; };
  const crossingGroups = crossings?.groups.map(group => ({
    paneBadge: paneBadge(group.paneId), paneTitle: paneTitle(group.paneId),
    rows: group.rows.map(row => ({ id: row.id, hue: hueOf(row.traceName), trace: shortName(row.traceName), value: row.value, current: row.id === currentRow })),
  }));
  const output = instance.outputTraceId ? derivedTraces.find(trace => trace.id === instance.outputTraceId) : undefined;
  const namedOutputs = namedTraceOutputs(instance.toolId).map(declaration => {
    const trace = derivedTraces.find(trace => trace.id === instance.outputTraceIds?.[declaration.key]);
    return { ...declaration, trace };
  });
  const createNamedOutput = (key: string) => {
    setMenu(null);
    analysisDispatch({ type: 'CREATE_ANALYSIS_OUTPUT', payload: { id: instance.id, key } });
  };
  const freezeOutput = (key?: string) => {
    setMenu(null);
    analysisDispatch({ type: 'FREEZE_ANALYSIS_COPY', payload: { id: instance.id, key } });
  };
  const renderOutputActions = (trace: Trace, key?: string) => {
    const label = `${traceLabel(trace)} actions`;
    const anchor = outputMenu?.traceId === trace.id ? outputMenu.anchor : null;
    const close = () => {
      setOutputMenu(null);
      anchor?.focus();
    };
    return <>
      <button type="button" className="an-icon-btn an-icon-btn--more" aria-label={label} aria-haspopup="menu"
        aria-expanded={anchor !== null} onClick={event => {
          setOutputMenu(anchor ? null : { traceId: trace.id, anchor: event.currentTarget });
        }}>···</button>
      {anchor && <PopoverAt label={label} at={anchor} onClose={() => setOutputMenu(null)} onEscape={close}>
        <KitMenu label={label} entries={[
          { label: 'Select trace', onSelect: () => {
            close();
            if (key === undefined) selectTrace(trace.name);
            else createNamedOutput(key);
          } },
          { label: 'Freeze as a copy', onSelect: () => { close(); freezeOutput(key); } },
        ]} />
      </PopoverAt>}
    </>;
  };
  const renameOutput = (value: string) => {
    if (!output) return;
    const label = value.trim() || instance.autoName || output.name;
    if (label === output.dn) return;
    const action = { type: 'RENAME_DERIVED' as const, payload: { traceId: output.id, label } };
    if (aggregate) aggregate.historyDispatch({ type: 'change', command: { slice: 'traces', action } }); else traceDispatch(action);
  };
  const disabledReason = instance.toolId === 'trace-math' && (!source || !second) ? 'Pick trace A and trace B.' : result.reason ?? (!source ? 'Pick a trace.' : undefined);
  const mathWarning = instance.toolId === 'trace-math' && source && second ? traceMathAdvice((instance.params['operation'] ?? 'add') as TraceMathOp, source, second) : undefined;
  // FFT names its trace before it exists and makes it in a frequency pane; its refusal reads once, on the Create row.
  const createNote = instance.toolId === 'fft'
    ? { name: source ? autoOutputName(instance, ctx.allKnownTraces) : 'FFT', note: 'Adds the spectrum in a frequency pane.' }
    : isEqualizer
      ? { name: source ? autoOutputName(instance, ctx.allKnownTraces) : 'EQ', note: 'Creates the equalized trace.' }
      : undefined;
  const summary = (isEye ? eyeKeySummary(eyeNumbers) : undefined) ?? (numbers?.warnings && numbers.summary ? `⚠ ${numbers.summary}` : numbers?.summary) ?? (crossings ? `${crossings.total} crossing${crossings.total === 1 ? '' : 's'}` : output ? `→ ${traceLabel(output)}` : undefined);

  const peakTable = instance.toolId === 'peak-table' ? result.outputs?.find(item => item.type === 'table') : undefined;
  const peakRows = peakTable?.type === 'table'
    ? peakTable.rows.flatMap(
      row => typeof row[0] === 'number' && typeof row[1] === 'number' && typeof row[2] === 'number'
        ? [{ n: row[0], x: row[1], y: row[2] }]
        : []
    )
    : [];
  const hasMarker = (x: number) => !!source && ctx.markers.some(marker => marker.trace === source.name && marker.freq === x);
  const missingPeaks = peakRows.filter(row => !hasMarker(row.x));
  const addMarker = (x: number) => { if (source && !hasMarker(x)) markerDispatch({ type: 'PLACE_MARKER', payload: { trace: source, targetFreq: x } }); };
  const addAllMarkers = () => {
    if (!source || !missingPeaks.length) return;
    const action = { type: 'PLACE_MARKERS' as const, payload: { trace: source, targetFreqs: missingPeaks.map(row => row.x) } };
    if (aggregate) aggregate.historyDispatch({ type: 'change', toastMessage: `Added ${missingPeaks.length} markers`, toastKind: 'apply-all', command: { slice: 'markers', action } });
    else markerDispatch(action);
    setMenu(null);
  };

  // IP3 needs four role markers (F1, F2, IM3L, IM3U). Auto-place finds the two tones and their third-order products
  // on the card's trace and places the four markers in one undo step, replacing earlier role markers.
  const autoPlaceIp3 = () => {
    if (!source) return;
    const pick = autoPickIp3(source.data);
    if (!pick.ok) { setIp3Note(pick.reason); setMenu(null); return; }
    setIp3Note(null); setMenu(null);
    const action = { type: 'SET_ROLE_MARKERS' as const, payload: { trace: source, items: pick.items.map(item => ({ freq: item.freq, label: item.label })) } };
    if (aggregate) aggregate.historyDispatch({ type: 'change', command: { slice: 'markers', action } });
    else markerDispatch(action);
  };

  const copy = (text: string) => { void navigator.clipboard?.writeText(text).catch(() => undefined); };
  const remove = () => {
    const action = { type: 'REMOVE_ANALYSIS' as const, payload: { id: instance.id } };
    if (aggregate) aggregate.historyDispatch({ type: 'change', toastMessage: `Removed ${title}`, toastKind: 'delete', command: { slice: 'analysis', action } });
    else analysisDispatch(action);
    if (analysisCount <= 1) uiDispatch({ type: 'SET', payload: { key: 'showRightPanel', value: false } });
  };
  const pickTrace = (anchor: HTMLElement) => openSelect(anchor, 'Trace', traceOptions, source?.id ?? '', value => setSource({ traceId: value }));

  // Correcting a unit: files and frozen copies can be edited; a card's live output follows its source, and Touchstone states its own.
  const unitEditable = (trace: Trace): boolean => !!aggregate
    && !(trace.kind === 'raw' && trace.touchstoneNetwork)
    && !analyses.some(card => analysisOutputIds(card).includes(trace.id));
  const editUnit = (anchor: HTMLElement, trace: Trace, axis: UnitAxis) => openSelect(anchor, `${axis.toUpperCase()} unit of ${traceLabel(trace)}`,
    [...UNIT_CHOICES[axis]], trace.units[axis] ?? 'unitless', unit => {
      const command = trace.kind === 'raw'
        ? { slice: 'files' as const, action: { type: 'SET_TRACE_UNIT' as const, payload: { traceId: trace.id, axis, unit } } }
        : { slice: 'traces' as const, action: { type: 'SET_DERIVED_UNIT' as const, payload: { traceId: trace.id, axis, unit } } };
      aggregate?.historyDispatch({ type: 'change', toastMessage: `${axis.toUpperCase()} unit of ${traceLabel(trace)} set to ${unit === 'unitless' ? 'none' : unit}`, command });
    });
  const inputs = [source, instance.toolId === 'trace-math' ? second : undefined].filter((trace): trace is Trace => !!trace);
  const refused = inputs.map(trace => toolAppliesTo(tool, trace)).find(capability => !capability.allowed);
  const fix = refused && !refused.allowed ? refused.fix : undefined;
  // The same way out after a run that had to assume an X unit, or two traces that cannot be combined.
  // Eye and Equalizer have no computed warnings of their own for a guessed X unit.
  const timeNote = (isEye || isEqualizer) && source && !refused ? xAssumption(source, 'time') : null;
  const unitDoubt = !!timeNote || !!numbers?.warnings?.some(text => /^X /.test(text))
    || (instance.toolId === 'trace-math' && !!source && !!second && mathRefusal(source, second) !== null);
  const unitFixTraces = fix?.xUnit || unitDoubt ? inputs.filter(unitEditable) : [];
  // The reason a card shows above its settings' results; the Create row does not repeat it.
  const cardMessage = !isEye && (!isEqualizer || fix) && !(createNote && !output && !(isEqualizer && fix))
    ? view?.message ?? result.reason : undefined;
  const unitFix = (unitFixTraces.length > 0 || (fix?.fft && source)) ? (
    <CardMsg tone="info" text={fix || result.reason ? 'Fix it here:' : 'Wrong unit?'}>
      {' '}
      {fix?.fft && source ? <button type="button" className="an-link" onClick={() => analysisDispatch({ type: 'ADD_ANALYSIS', payload: { toolId: 'fft', source: { traceId: source.id } } })}>Add FFT</button> : null}
      {unitFixTraces.map((trace, index) => <button key={trace.id} type="button" className="an-link" title={`Change the X unit of ${traceLabel(trace)}; undo with Ctrl+Z`}
        onClick={event => editUnit(event.currentTarget, trace, 'x')}>{inputs.length > 1 ? `Change X unit of ${index === 0 ? 'A' : 'B'}` : 'Change X unit'}</button>)}
    </CardMsg>
  ) : null;

  const eyePlots = isEye ? (
    <section aria-label="Create trace" className="an-eye-create">
      <div>Create trace</div>
      <div className="an-eye-create__buttons">
        {namedOutputs.map(({ key, title, trace }) => <Btn key={key} small variant="slate" active={!!trace}
          aria-pressed={!!trace} disabled={!trace && !source} onClick={() => createNamedOutput(key)}>
          {trace && <CheckIcon />}{title}
        </Btn>)}
      </div>
      {namedOutputs.map(({ key, title, trace }) => {
        if (!trace) return null;
        const panes = ctx.tracePaneMap[trace.name] ?? [];
        const reason = trace.parameters?.['outputReason'];
        const noRoom = aggregate && !appendPaneSlot(aggregate.state.layout.grid, maxGrid).added.length;
        return <div key={key} data-testid={`eye-output-${key}`}>
          <div className="an-output">
            <span className="an-output__fx" aria-hidden="true">ƒ</span>
            <span className="an-output__swatch" style={{ background: ctx.resolveTraceColor(trace) }} />
            <span className="an-output__name" title={traceLabel(trace)}>{traceLabel(trace)}</span>
            {panes.length ? panes.map(id => <span className="an-pane-badge" key={id} title={paneTitle(id)}>{paneBadge(id)}</span>)
              : <span className="an-output__note" title={noRoom ? gridLimitMessage(maxGrid) : undefined}>Not in a pane</span>}
            {renderOutputActions(trace, key)}
            <button type="button" className="lp-icon-btn" aria-label={`Remove ${title}`} onClick={() => {
              aggregate?.historyDispatch({
                type: 'change', command: { slice: 'deleteTrace', traceId: trace.id },
                toastKind: 'delete', toastMessage: `Removed ${traceLabel(trace)}`,
              });
            }}><CloseIcon /></button>
          </div>
          {!panes.length && noRoom && <CardMsg tone="info" text={`${title} · ${gridLimitMessage(maxGrid)}.`} />}
          {typeof reason === 'string' && <CardMsg tone="warning" text={`${title} · ${reason}`} />}
        </div>;
      })}
    </section>
  ) : null;

  return (
    <>
      <AnalysisCard
        id={instance.id}
        dropTarget={dropTarget}
        dragHandle={dragHandle}
        kind={tool.kind === 'math' ? 'math' : 'measure'}
        title={title}
        titleControl={editingTitle ? <input className="an-card__title an-input" aria-label="Eye card name"
          defaultValue={title} ref={element => { if (element) { element.focus(); element.select(); } }}
          onClick={event => event.stopPropagation()}
          onKeyDown={event => {
            event.stopPropagation();
            if (event.key === 'Enter') event.currentTarget.blur();
            if (event.key === 'Escape') { event.preventDefault(); setEditingTitle(false); }
          }}
          onBlur={event => {
            const name = event.currentTarget.value.trim();
            setEditingTitle(false);
            if (name !== title) renameEye(name);
          }} /> : undefined}
        source={sourceText}
        {...(source ? { sourceHue: hueOf(source.name) } : {})}
        collapsed={instance.collapsed}
        stale={stale}
        {...(hasOverlay
          ? {
            overlay: {
              on: instance.overlay !== false,
              onToggle: () => analysisDispatch({ type: 'SET_ANALYSIS_OVERLAY', payload: { id: instance.id, overlay: instance.overlay === false } })
            }
          }
          : {})}
        {...(summary ? { summary } : {})} menuOpen={menu !== null}
        paneChips={tool.kind === 'measure' ? (() => {
          const shownIn = ctx.panes.filter(pane => pane.renderMode === 'results' && pane.resultsSource === instance.id);
          if (!shownIn.length) return null;
          return shownIn.map(pane => (
            <button
              key={pane.id}
              type="button"
              className="an-in-pane-chip"
              data-testid={`analysis-in-pane-${instance.id}-${pane.id}`}
              onClick={event => {
                event.stopPropagation();
                paneDispatch({ type: 'SET_ACTIVE_PANE', payload: pane.id });
                const el = document.querySelector<HTMLElement>(`[data-testid="chart-pane-${pane.id}"]`);
                if (el) {
                  el.classList.remove('is-results-flash');
                  void el.offsetWidth;
                  el.classList.add('is-results-flash');
                  window.setTimeout(() => el.classList.remove('is-results-flash'), 650);
                }
              }}
            >
              In {paneTitle(pane.id)}
            </button>
          ));
        })() : null}
        onToggle={() => analysisDispatch({ type: 'SET_ANALYSIS_COLLAPSED', payload: { id: instance.id, collapsed: !instance.collapsed } })}
        onMenu={(anchor, at) => { setMenuView('main'); setMenuPoint(at); setMenu(anchor); }} onRemove={remove}>
        {isEye ? null
          : isEqualizer ? <EqualizerSettings instance={instance} source={source} traces={ctx.allKnownTraces} traceField={traceField} openSelect={openSelect} onParams={setParams} />
          : fields.length > 0 && !isLine ? <Params cardId={instance.id} fields={fields} /> : null}
        {isEye && <>
          <EyeKeyStrip numbers={eyeNumbers} />
          <EyeCardTabs cardId={instance.id} hasSource={!!source} plotCount={namedOutputs.filter(output => output.trace).length}
            results={<EyeDiagramResults instance={instance} groups={eyeGroups} result={eyeResult} sourcePane={eyeSourcePane}
              reason={result.reason} closed={closedEyeGroups} onGroups={setClosedEyeGroups} onParams={setParams}
              targetBer={{ id: 'targetBer', label: berField.title, control: {
                type: 'select', value: targetBer,
                onOpen: anchor => openSelect(anchor, berField.title, berField.options.map(value => ({ label: value, value })),
                  targetBer, value => setParam('targetBer', value)),
              } }} />}
            setup={<EyeDiagramSettings key={source?.id} instance={instance} result={eyeResult} source={source} sourcePane={eyeSourcePane}
              traceField={traceField} hue={eyeHue} theme={theme === 'light' ? 'light' : 'dark'} openSelect={openSelect} onParams={setParams}
              openSections={eyeSetupOpen} onSections={setEyeSetupOpen} />}
            plots={eyePlots} />
          {newEyePlan && !newEyePlan.ok && source && <div data-message-code={newEyePlan.code}>
            <CardMsg tone="info" text="No pane is free.">
              <div className="an-eye-placement">
                <span>Show in</span>
                <Select aria-label="Show eye in a pane" value={replacementId ?? ''} onChange={event => setEyePaneChoice(event.target.value)}>
                  {!replacementId && <option value="">No compatible pane</option>}
                  {eyeChoices.map(choice => <option key={choice.id} value={choice.id} disabled={!choice.allowed}>{choice.label}{choice.reason ? ` · ${choice.reason}` : ''}</option>)}
                </Select>
                <Btn small disabled={!replacementId} onClick={() => { if (replacementId) showEye(replacementId); }}>Show eye</Btn>
              </div>
            </CardMsg>
          </div>}
          <div className="an-output an-eye-output">
            <span className="an-output__arrow" aria-hidden="true">→</span>
            {instance.ownedPaneId ? <>
              <span>Shown in</span>
              <span className="an-pane-badge" title={paneTitle(instance.ownedPaneId)}>{paneBadge(instance.ownedPaneId)}</span>
              <span>Eye pane · {instance.params['uiShown'] ?? eyeDiagramTool.params.uiShown.defaultValue} UI</span>
            </> : <>
              <span>Not shown ·</span>
              <Btn small aria-haspopup="menu" aria-expanded={eyePaneAnchor !== null} disabled={!newEyePlan || !source} onClick={event => setEyePaneAnchor(event.currentTarget)}>
                Show in a pane <CaretDownIcon />
              </Btn>
            </>}
            <button type="button" className="an-link an-eye-output__copy" onClick={() => copy(eyeResultsText(eyeGroups))}>Copy results</button>
          </div>
        </>}
        <Results>
        {!result.reason && numbers?.warnings?.map(text => <CardMsg key={text} tone="warning" text={text} />)}
        {numbers?.facts ? <div className="an-result__note" data-testid="analysis-facts">{numbers.facts}</div> : null}
        {stimulus && !stimulus.identical && !stimulus.domainMismatch && source && second
          ? <CardMsg
            tone="warning"
            text={`Stimulus mismatch. A: ${stimulus.aCount} points, ${formatCrossingValue(
              stimulus.aRange[0], source.units.x, significantStep(stimulus.aRange[0], 6)
            )} to ${formatCrossingValue(
              stimulus.aRange[1], source.units.x, significantStep(stimulus.aRange[1], 6)
            )}. B: ${stimulus.bCount} points, ${formatCrossingValue(
              stimulus.bRange[0], second.units.x, significantStep(stimulus.bRange[0], 6)
            )} to ${formatCrossingValue(
              stimulus.bRange[1], second.units.x, significantStep(stimulus.bRange[1], 6)
            )}. Using ${({ a: "A's points", b: "B's points", both: 'the points of both' } as Record<string, string>)[resolvePoints(source, second, instance.params['points'])]} with ${String(instance.params['fill'] || DEFAULT_FILL)} fill, only where both have data.`}
          />
          : null}
        {mathWarning ? <CardMsg tone="warning" text={mathWarning} /> : null}
        {ip3Note ? <CardMsg tone="warning" text={ip3Note} /> : null}
        {timeNote ? <CardMsg tone="warning" text={timeNote} /> : null}
        {cardMessage
          ? <CardMsg
            tone="warning"
            text={cardMessage}
            {...(instance.toolId === 'ip3' && source ? { action: { label: 'Auto-place markers', onClick: autoPlaceIp3 } } : {})}
            {...(!NO_SOURCE_PICKER.has(instance.toolId) && !source
              ? {
                action: {
                  label: 'Pick a trace',
                  onClick: () => {
                    const button = document.querySelector<HTMLElement>(`[data-testid="analysis-card-${instance.id}"] .an-select`);
                    if (button) pickTrace(button);
                  }
                }
              }
              : {})}
          />
          : null}
        {unitFix}
        {!result.reason && numbers?.result ? <Result {...numbers.result} /> : null}
        {!result.reason && instance.toolId === 'peak-table' && peakRows.length ? <div className="an-peak-rows">{peakRows.map(row => {
          const selected = highlightedPeak?.analysisId === instance.id && highlightedPeak.n === row.n;
          const exists = hasMarker(row.x);
          return <div key={row.n} className="an-peak-row" data-testid={`peak-row-${row.n}`}>
            <button
              type="button"
              className="an-peak-row__select"
              aria-pressed={selected}
              onClick={() => analysisDispatch({ type: 'SET_HIGHLIGHTED_PEAK', payload: selected ? null : { analysisId: instance.id, n: row.n } })}
            >
              <span>#{row.n} · {formatCrossingValue(row.x, units.x, significantStep(row.x, 6))}</span><span>{formatCrossingValue(row.y, units.y, significantStep(row.y, 6))}</span>
            </button>
            <button type="button" className="an-btn" disabled={exists} aria-label={exists ? 'Already a marker here' : undefined} title={exists ? 'Already a marker here' : 'Add marker'} onClick={() => addMarker(row.x)}>{exists ? <CheckIcon /> : '+ Marker'}</button>
          </div>;
        })}</div> : !result.reason && numbers && numbers.rows.length > 0 ? <KeyValues rows={numbers.rows} /> : null}
        {!result.reason && crossingGroups ? (
          <CrossingsList groups={crossingGroups} valueLabel={valueLabel} {...(crossings?.capNote ? { capNote: crossings.capNote } : {})}
            onSelect={setCurrentRow}
            onCopy={() => copy(crossingsCsv(crossings?.groups ?? [], paneBadge, valueLabel))} />
        ) : null}
        {tool.kind === 'math' ? (
          <>
            {!result.reason && typeof output?.parameters?.['outputReason'] === 'string'
              ? <CardMsg tone="warning" text={output.parameters['outputReason']} />
              : null}
            {output
              ? <div className="an-output" tabIndex={0} onKeyDown={event => { if (event.key === 'F2') { event.preventDefault(); event.stopPropagation(); setEditingOutput(true); } }}>
                  <span className="an-output__arrow" aria-hidden="true">→</span><span
                    className="an-output__swatch is-created"
                    style={{ '--h': hueOf(output.name) } as CSSProperties}
                  /><span className="an-output__fx" aria-hidden="true">ƒ</span>
                  {editingOutput
                    ? <input
                      className="an-output__name"
                      aria-label="Trace name"
                      data-testid="trace-name-input"
                      defaultValue={traceLabel(output)}
                      ref={el => {
                        if (el && document.activeElement !== el) { el.focus(); el.select(); }
                      }}
                      onBlur={event => {
                        renameOutput(event.currentTarget.value);
                        setEditingOutput(false);
                      }}
                      onKeyDown={event => {
                        event.stopPropagation();
                        if (event.key === 'Enter') event.currentTarget.blur();
                        if (event.key === 'Escape') { event.preventDefault(); setEditingOutput(false); }
                      }}
                    />
                    : <span className="an-output__name" onDoubleClick={() => setEditingOutput(true)}>
                      {traceLabel(output)}
                    </span>}
                  {(ctx.tracePaneMap[output.name] ?? []).map(paneBadge).map(pane => <span key={pane} className="an-pane-badge">{pane}</span>)}<span className="an-output__note">follows inputs</span>
                  {renderOutputActions(output)}
                </div>
              : <CreateRow
                {...(disabledReason ? { disabledReason } : {})}
                {...createNote}
                quiet={!!cardMessage && cardMessage === disabledReason}
                onCreate={() => analysisDispatch({ type: 'CREATE_ANALYSIS_OUTPUT', payload: { id: instance.id } })}
              />}
            {isEqualizer && (
              <div className="an-eq-actions">
                <Btn
                  small
                  disabled={!!disabledReason}
                  title={disabledReason ?? 'Add an Eye diagram card on the equalized output'}
                  onClick={() => analysisDispatch({ type: 'EQUALIZER_ADD_EYE', payload: { id: instance.id } })}
                >
                  Add Eye card
                </Btn>
                <Btn
                  small
                  disabled={!!disabledReason}
                  title={disabledReason ?? 'Open Eye panes for the source and equalized output side by side'}
                  onClick={() => analysisDispatch({ type: 'EQUALIZER_COMPARE_EYES', payload: { id: instance.id } })}
                >
                  Compare eyes
                </Btn>
              </div>
            )}
          </>
        ) : null}
        </Results>
      </AnalysisCard>
      {eyePaneAnchor && !instance.ownedPaneId && <EyePaneChoice anchor={eyePaneAnchor} placement={eyePlacement}
        replacementId={replacementId} onClose={() => setEyePaneAnchor(null)} onChooseReplacement={paneId => {
          setEyePaneChoice(paneId);
          if (instance.collapsed) analysisDispatch({ type: 'SET_ANALYSIS_COLLAPSED', payload: { id: instance.id, collapsed: false } });
        }} />}
      {select ? (
        <PopoverAt label={select.title} at={select.anchor} onClose={() => setSelect(null)} keepAnchorVisible>
          <KitMenu label={select.title} title={select.title} checklist style={{ width: 260 }}
            entries={select.options.length
              ? (() => {
                const items: Parameters<typeof KitMenu>[0]['entries'] = [];
                let lastGroup: string | undefined;
                for (const option of select.options) {
                  if (option.group && option.group !== lastGroup) {
                    items.push({ heading: option.group });
                    lastGroup = option.group;
                  }
                  items.push({
                    id: option.value,
                    label: option.label,
                    hint: option.hint,
                    aside: option.aside,
                    note: option.note ?? option.disabledReason,
                    noteBelow: true,
                    swatch: option.swatch,
                    checked: option.value === select.value,
                    disabledReason: option.disabledReason,
                    onSelect: () => { select.onPick(option.value); setSelect(null); },
                  });
                }
                return items;
              })()
              : [{ label: 'No visible traces', disabledReason: 'Load or show a trace first' }]} />
        </PopoverAt>
      ) : null}
      {menu ? (
        <PopoverAt key={menuView} label={menuView === 'create-trace' ? 'Create trace' : menuView === 'show-in' ? 'Show in pane' : `${title} actions`} at={menuPoint ?? menu} onClose={() => { setMenu(null); setMenuView('main'); }}>
          {menuView === 'create-trace' ? (
            <KitMenu label="Create trace" title="Create trace" checklist entries={namedOutputs.flatMap(({ key, title, trace }) => [
              { id: key, label: title, checked: !!trace, disabledReason: !trace && !source ? 'Pick a trace first.' : undefined,
                onSelect: () => createNamedOutput(key) },
              ...(trace ? [{ id: `${key}-freeze`, label: `Freeze ${title} as a copy`, command: true,
                onSelect: () => freezeOutput(key) }] : []),
            ])} />
          ) : menuView === 'show-in' && tool.kind === 'measure' && !isEye ? (() => {
            const grid = aggregate?.state.layout.grid ?? { cols: 1, rows: 1, colWeights: [1], rowWeights: [1], merges: [] };
            const newPaneRule = newResultsPaneOutcome(grid, maxGrid);
            const paneEntries = ctx.panes.map(pane => {
              const hasTraces = Object.values(ctx.tracePaneMap).some(ids => ids.includes(pane.id));
              const existing = pane.resultsSource ? analyses.find(item => item.id === pane.resultsSource) : undefined;
              const existingLine = existing?.source.lineId != null
                ? ctx.refLines.find(ref => ref.id === existing.source.lineId)
                : undefined;
              const currentCardTitle = existing
                ? analysisCardTitle(existing, existingLine)
                : getLastKnownAnalysisCardTitle(pane.resultsSource);
              const outcome = resultsPaneTargetOutcome({
                pane,
                paneLabel: paneTitle(pane.id),
                hasTraces,
                card: { id: instance.id, title, kind: tool.kind },
                currentCardTitle,
              });
              if (outcome.accepted) {
                return {
                  id: pane.id,
                  label: outcome.menuLabel,
                  onSelect: () => {
                    paneDispatch({ type: 'SHOW_RESULTS_IN_PANE', payload: { paneId: pane.id, instanceId: instance.id } });
                    setMenu(null);
                    setMenuView('main');
                  },
                };
              }
              return {
                id: pane.id,
                label: outcome.menuLabel,
                note: outcome.menuReason,
                noteBelow: true,
                disabledReason: outcome.menuReason,
              };
            });
            return (
              <KitMenu
                label="Show in pane"
                title="Show in pane"
                style={{ width: 240 }}
                entries={[
                  ...paneEntries,
                  'separator' as const,
                  {
                    id: 'new-results-pane',
                    label: newPaneRule.menuLabel,
                    command: true,
                    ...(newPaneRule.allowed
                      ? {
                        onSelect: () => {
                          if (aggregate) {
                            aggregate.historyDispatch({
                              type: 'change',
                              command: { slice: 'panes', action: { type: 'SHOW_RESULTS_IN_NEW_PANE', payload: { instanceId: instance.id } }, maxGrid },
                            });
                          } else {
                            paneDispatch({ type: 'SHOW_RESULTS_IN_NEW_PANE', payload: { instanceId: instance.id } });
                          }
                          setMenu(null);
                          setMenuView('main');
                        },
                      }
                      : { disabledReason: newPaneRule.reason, note: newPaneRule.reason, noteBelow: true }),
                  },
                ]}
              />
            );
          })() : (
            <KitMenu label={`${title} actions`} entries={[
              ...(namedOutputs.length ? [{ label: 'Create trace', aside: '▸', onSelect: () => setMenuView('create-trace') }] : []),
              ...(instance.ownedPaneId && aggregate ? [{
                label: 'Close eye', onSelect: () => {
                  const targetPaneId = instance.ownedPaneId;
                  if (!targetPaneId) return;
                  setMenu(null);
                  aggregate.dispatch({ slice: 'remove-pane', targetPaneId, expectedRevision: aggregate.state.revision, confirmed: true });
                },
              }] : []),
              ...(isEye && !instance.ownedPaneId ? [{
                label: 'Show eye', disabledReason: !newEyePlan || !source ? 'Pick a trace first.' : undefined,
                onSelect: () => {
                  setMenu(null);
                  if (newEyePlan?.ok) showEye();
                  else setEyePaneAnchor(menu);
                },
              }] : []),
              ...(isEye ? [{
                label: 'Rename', onSelect: () => { setMenu(null); setEditingTitle(true); },
              }, {
                label: 'Expand all groups', onSelect: () => {
                  setMenu(null);
                  setClosedEyeGroups([]);
                  if (instance.collapsed) analysisDispatch({ type: 'SET_ANALYSIS_COLLAPSED', payload: { id: instance.id, collapsed: false } });
                },
              }] : []),
              ...(instance.toolId === 'ip3' ? [{ label: 'Auto-place markers', ...(!source ? { disabledReason: 'Pick a trace first' } : {}), onSelect: autoPlaceIp3 }] : []),
              ...(instance.toolId === 'peak-table'
                ? [
                  {
                    label: 'Add all as markers',
                    ...(!missingPeaks.length || !source ? { disabledReason: 'All peaks already have markers' } : {}),
                    onSelect: addAllMarkers
                  }
                ]
                : []),
              ...(tool.kind === 'math' && output
                ? [
                  {
                    label: 'Freeze as a copy',
                    onSelect: () => freezeOutput()
                  }
                ]
                : []),
              ...(output && instance.autoName !== undefined && output.dn !== instance.autoName ? [{ label: 'Reset name', onSelect: () => { setMenu(null); renameOutput(''); } }] : []),
              ...(tool.kind === 'measure'
                ? [
                  {
                    label: 'Show in pane…',
                    disabledReason: isEye ? 'Eye measurements are grouped on this card.' : undefined,
                    onSelect: () => setMenuView('show-in'),
                  }
                ]
                : []),
              ...(tool.kind === 'measure' || output
                ? [
                  {
                    label: 'Copy results',
                    onSelect: () => {
                      setMenu(null);
                      copy(isEye ? eyeResultsText(eyeGroups) : crossings ? crossingsCsv(crossings.groups, paneBadge, valueLabel) : resultsText(title, numbers));
                    }
                  },
                  ...(!isEye ? ['separator' as const] : []),
                ]
                : []),
              ...(!isEye && !isEqualizer && !isLine ? (['x', 'y'] as const).map(axis => ({
                label: `Change ${axis.toUpperCase()} unit of trace…`,
                disabledReason: !source ? 'Pick a trace first.' : unitEditable(source) ? undefined : source.kind === 'raw' ? 'A Touchstone file states its own units.' : 'This trace follows its card: change the unit on the source trace.',
                onSelect: () => { setMenu(null); if (source) editUnit(menu, source, axis); },
              })) : []),
              ...(!isEye ? [{ label: 'Remove', danger: true, onSelect: () => { setMenu(null); remove(); } }] : []),
            ]} />
          )}
        </PopoverAt>
      ) : null}
    </>
  );
}
