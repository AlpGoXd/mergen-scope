import { useEffect, useMemo, useRef, useState } from 'react';
import { useFileDispatch, useFileState } from '../../stores/file-store';
import type { WizardEntry } from '../../stores/file-store';
import { useOptionalAggregateWorkspace } from '../../stores/aggregate-workspace-store';
import { useAsk } from '../../stores/dialog-store';
import { replaceWorkspaceText, sameNameText } from '../../domain/confirm-text';
import { copyName } from '../../domain/open-files-plan';
import { workspaceCounts } from '../../hooks/use-file-import';
import { useTraceState } from '../../stores/trace-store';
import { useMarkerState } from '../../stores/marker-store';
import type { OpenChoice } from '../../types/open-files-plan';
import type { WizardConfig } from '../../types/file';
import { breaksFrequencyGaps } from '../../domain/sweep-bands';
import { contentLines, detectSParameterNetwork, detectTabular } from '../../domain/parsers/tabular-detect';
import type { TabularDetection } from '../../domain/parsers/tabular-detect';
import {
  columnDisplayName, columnRole, hasColumnNames, hasNonIncreasingFrequencies, importableYCols, listNames, matchPriorColumns,
  networkCellName, networkOverviewPlot, networkPreviewCell, overviewPlot, plotCaption, previewCaption, previewRangeSummary,
  readNumericTable, setColumnRole, unmappedNetworkCells, wizardBlocker, wizardLayout,
} from '../../domain/import-wizard';
import type { ColumnRole, WizardLayout } from '../../domain/import-wizard';
import { useWizardTraceColors } from '../../hooks/use-wizard-trace-colors';
import { Btn } from '../shared/Btn';
import { Icon, MessageBar, Segmented } from '../shared/Controls';
import { WizardPreviewTable, PREVIEW_ROWS } from './WizardPreviewTable';
import { WizardSettings } from './WizardSettings';
import { WizardPreviewPlot } from './WizardPreviewPlot';
import { BinaryWizardDialog } from './BinaryWizardDialog';
import './import-wizard.css';

/** What the dialog starts from, worked out once per file: the guess, the settings and how the file reads with them. */
function openingState(entry: WizardEntry): { detection: TabularDetection; config: WizardConfig; layout: WizardLayout } {
  const lines = contentLines(entry.rawText);
  const detection = detectTabular(entry.rawText, lines);
  const base = entry.suggestedConfig ?? detection.config;
  const layout = wizardLayout(entry.rawText, base, lines);
  return { detection, config: { ...base, headers: layout.headers }, layout };
}

/** Is focus somewhere Enter already means something else (a button, a menu, a list)? */
function enterIsTaken(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest('.ui-popover')) return true;
  return target instanceof HTMLButtonElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement;
}

export function ImportWizardModal() {
  const { wizardQueue, files } = useFileState();
  const active = wizardQueue[0];
  // "File i of n" counts every file queued since the wizard last closed.
  const seen = useRef(new Set<string>());
  if (!active) seen.current.clear();
  for (const entry of wizardQueue) if (entry.mode !== 'edit') seen.current.add(entry.id);
  if (!active) return null;
  const total = Math.max(1, seen.current.size);
  const queued = wizardQueue.filter(entry => entry.mode !== 'edit').length;
  const position = active.mode === 'edit' ? 1 : total - queued + 1;
  const displayTotal = active.mode === 'edit' ? 1 : total;
  const priorFile = active.mode === 'edit' ? files.find(file => String(file.id) === active.id) : undefined;
  const isBinaryView = (active.wizardView ?? (active.rawBinary ? 'binary' : 'text')) === 'binary';
  if (isBinaryView && active.rawBinary) {
    const others = wizardQueue.slice(1).filter(entry => entry.mode !== 'edit' && (entry.wizardView ?? (entry.rawBinary ? 'binary' : 'text')) === 'binary' && Boolean(entry.rawBinary));
    return <BinaryWizardDialog key={active.id} entry={active} buffer={active.rawBinary} position={position} total={displayTotal} others={others} queue={wizardQueue} priorFile={priorFile} />;
  }
  return <WizardDialog key={active.id} entry={active} position={position} total={displayTotal} others={wizardQueue.slice(1).filter(entry => entry.mode !== 'edit' && (entry.wizardView ?? (entry.rawBinary ? 'binary' : 'text')) === 'text')} queue={wizardQueue} priorFile={priorFile} />;
}

interface WizardDialogProps {
  entry: WizardEntry;
  position: number;
  total: number;
  others: readonly WizardEntry[];
  queue: readonly WizardEntry[];
  priorFile: ReturnType<typeof useFileState>['files'][number] | undefined;
}

function WizardDialog({ entry, position, total, others, queue, priorFile }: WizardDialogProps) {
  const fileDispatch = useFileDispatch();
  const aggregate = useOptionalAggregateWorkspace();
  const ask = useAsk();
  // True while an app dialog asks about this batch: the wizard's own Enter / Esc wait.
  const asking = useRef(false);
  const { allKnownTraces } = useTraceState();
  const { markers } = useMarkerState();
  const [opening] = useState(() => openingState(entry));
  const [config, setConfig] = useState<WizardConfig>(opening.config);
  const [rowLimit, setRowLimit] = useState(PREVIEW_ROWS);
  const [applyToOthers, setApplyToOthers] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const editing = entry.mode === 'edit';

  const { detection } = opening;
  const layout = useMemo(() => {
    const first = opening.config;
    const unchanged = config.delimiter === first.delimiter && config.valueDelimiter === first.valueDelimiter && config.skipRows === first.skipRows;
    return unchanged ? opening.layout : wizardLayout(entry.rawText, config, opening.layout.lines);
  }, [entry.rawText, config.delimiter, config.valueDelimiter, config.skipRows]);
  const headers = layout.headers;
  const named = hasColumnNames(config, headers);
  const yCols = importableYCols(config, layout);
  // Whole-file plot: numbers are read when the layout changes; roles only pick and re-reduce columns.
  const numericTable = useMemo(() => readNumericTable(layout.lines, config, config.skipRows, layout.headers.length), [layout, config.delimiter, config.valueDelimiter, config.skipRows]);
  const baseBlocker = wizardBlocker(config, layout);
  const blocker = baseBlocker ?? (config.network && hasNonIncreasingFrequencies(numericTable, config.xCol) ? 'Frequencies must be strictly increasing.' : null);
  // yCols is a fresh array each render; compare it by content.
  const yColsKey = yCols.join(',');
  const networkKey = config.network
    ? `${config.network.portCount}:${config.network.format}:${config.network.angleUnit}:${config.network.cells.map(c => `${c.row}.${c.col}.${c.first}.${c.second}`).join(',')}`
    : '';
  const splitBands = breaksFrequencyGaps(config);
  const plot = useMemo(
    () => config.network
      ? networkOverviewPlot(numericTable, config.xCol, config.network, PREVIEW_ROWS)
      : overviewPlot(numericTable, config.xCol, yCols, PREVIEW_ROWS, undefined, splitBands),
    [numericTable, config.xCol, yColsKey, splitBands, networkKey],
  );
  const previewCell = config.network ? networkPreviewCell(config.network) : undefined;
  const previewCellName = previewCell ? networkCellName(previewCell) : null;
  const rangeText = useMemo(() => {
    const range = config.network
      ? previewRangeSummary(plot, { ...config, domain: 'frequency', yUnit: 'dB', yMult: 1 })
      : previewRangeSummary(plot, config);
    return range && previewCellName ? `|${previewCellName}| · ${range}` : range;
  }, [plot, config.domain, config.xUnit, config.yUnit, config.xMult, config.yMult, Boolean(config.network), previewCellName]);

  // Import settings on an open file: which existing trace each Y column continues, and which traces go away.
  const prior = useMemo(() => {
    if (!priorFile) return [];
    const identities = priorFile.columnIdentities ?? [];
    const displays = priorFile.displayTraces ?? [];
    return identities.map((identity, index) => {
      const display = displays[index];
      const trace = display ? allKnownTraces.find(item => item.id === display.id || item.parameters?.['displayTraceId'] === display.id) : undefined;
      return { identity, trace };
    });
  }, [priorFile, allKnownTraces]);
  const matches = matchPriorColumns(prior.map(item => item.identity), yCols, headers, named);
  const keepIds = matches.map(index => (index >= 0 ? prior[index]?.trace?.id ?? null : null));
  const removed = prior.filter((_, index) => !matches.includes(index));
  const removedIds = removed.flatMap(item => (item.trace ? [item.trace.id] : []));
  const removedMarkers = markers.filter(marker => removed.some(item => item.trace && item.trace.name === marker.trace)).length;
  const yColors = useWizardTraceColors(keepIds, editing ? removedIds : []);
  const colors = headers.map((_, col) => { const at = yCols.indexOf(col); return at >= 0 ? yColors[at] : undefined; });

  const updateLayout = (delimiter: string, skipRows: number, valueDelimiter?: WizardConfig['valueDelimiter']) => {
    setConfig(prev => {
      const next = { ...prev, delimiter, valueDelimiter, skipRows };
      const nextLayout = wizardLayout(entry.rawText, next, opening.layout.lines);
      if (prev.network) {
        const sameSep = prev.delimiter === delimiter && prev.valueDelimiter === valueDelimiter;
        const xCol = sameSep && nextLayout.numeric.includes(prev.xCol) ? prev.xCol : (nextLayout.numeric[0] ?? 0);
        const redetected = detectSParameterNetwork(nextLayout.headers, nextLayout.numeric, xCol);
        const keptCells = prev.network.cells.filter(
          cell => cell.first < nextLayout.headers.length && cell.second < nextLayout.headers.length,
        );
        const network = redetected ?? { ...prev.network, cells: keptCells };
        return { ...next, xCol, yCols: nextLayout.numeric.filter(col => col !== xCol), headers: nextLayout.headers, network };
      }
      // A new layout re-detects the roles when the old ones no longer fit.
      const fits = prev.delimiter === delimiter && prev.valueDelimiter === valueDelimiter && nextLayout.numeric.includes(prev.xCol) && prev.yCols.some(col => nextLayout.numeric.includes(col));
      const xCol = fits ? prev.xCol : nextLayout.numeric[0] ?? 0;
      const roles = fits ? { xCol: prev.xCol, yCols: prev.yCols.filter(col => col < nextLayout.headers.length) } : { xCol, yCols: nextLayout.numeric.filter(col => col !== xCol) };
      return { ...next, ...roles, headers: nextLayout.headers };
    });
  };

  const resolveDecisions = async (batchId: string, resolving: readonly WizardEntry[]) => {
    const batch = resolving.find(item => item.pendingBatch?.id === batchId)?.pendingBatch;
    const decisions: Record<string, { choice: OpenChoice; expectedFileId?: string }> = {};
    let workspaceChoice: 'replace' | undefined;
    if (!batch || !aggregate) return { ok: true as const, decisions, workspaceChoice };
    const current = aggregate.state;
    if (batch.workspace) {
      const counts = workspaceCounts(current);
      if (counts) { if (await ask(replaceWorkspaceText(counts)) !== 'confirm') return { ok: false as const }; workspaceChoice = 'replace'; }
    }
    const opened = batch.workspace?.snapshot.files ?? current.files.files;
    const names = new Set(opened.map(file => file.fileName));
    for (const input of batch.inputs) {
      const existing = opened.find(file => file.fileName === input.name);
      if (!existing || input.choice === 'copy' || (input.choice === 'replace' && input.expectedFileId === String(existing.id))) continue;
      const answer = await ask(sameNameText(input.name, copyName(input.name, names)));
      if (answer === 'cancel') return { ok: false as const };
      const choice: OpenChoice = answer === 'confirm' ? 'replace' : 'copy';
      if (choice === 'copy') names.add(copyName(input.name, names));
      decisions[input.id] = { choice, expectedFileId: choice === 'replace' ? String(existing.id) : undefined };
    }
    return { ok: true as const, decisions, workspaceChoice };
  };

  const confirm = async () => {
    if (blocker || asking.current) return;
    const resolving = [entry, ...(applyToOthers ? others : [])];
    const configs = new Map(resolving.map(item => [item.id, item === entry ? config : { ...config, headers: wizardLayout(item.rawText, config).headers }]));
    // A batch opens once all its files are resolved; ask its open questions with the last one.
    const finalFor = new Map<string, { decisions: Record<string, { choice: OpenChoice; expectedFileId?: string }>; workspaceChoice?: 'replace' }>();
    for (const item of resolving) {
      const batchId = item.pendingBatch?.id;
      if (!batchId || finalFor.has(batchId)) continue;
      const left = queue.filter(other => other.pendingBatch?.id === batchId && !resolving.includes(other));
      if (left.length) continue;
      asking.current = true;
      const answer = await resolveDecisions(batchId, resolving).finally(() => { asking.current = false; });
      if (!answer.ok) return;
      finalFor.set(batchId, { decisions: answer.decisions, workspaceChoice: answer.workspaceChoice });
    }
    resolving.forEach(item => {
      const batchId = item.pendingBatch?.id;
      const isLast = batchId ? resolving.filter(other => other.pendingBatch?.id === batchId).at(-1) === item : true;
      const extra = batchId && isLast ? finalFor.get(batchId) : undefined;
      fileDispatch({ type: 'RESOLVE_WIZARD', payload: { id: item.id, config: configs.get(item.id) ?? config, ...(extra ? { decisions: extra.decisions, workspaceChoice: extra.workspaceChoice } : {}) } });
    });
  };
  const skipFile = () => fileDispatch({ type: 'SKIP_WIZARD', payload: { id: entry.id } });
  const cancel = () => (editing ? skipFile() : fileDispatch({ type: 'SKIP_ALL_WIZARD' }));

  const confirmRef = useRef(confirm); confirmRef.current = confirm;
  const cancelRef = useRef(cancel); cancelRef.current = cancel;
  useEffect(() => {
    dialogRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || asking.current) return;
      if (event.key === 'Escape') { event.preventDefault(); cancelRef.current(); }
      else if (event.key === 'Enter' && !enterIsTaken(event.target)) { event.preventDefault(); void confirmRef.current(); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const mappedNetworkCols = useMemo(
    () => new Set(config.network?.cells.flatMap(cell => [cell.first, cell.second].filter(idx => idx >= 0)) ?? []),
    [config.network],
  );
  const networkCellKeepIds = useMemo(
    () => (config.network?.cells ?? []).map(() => null),
    [config.network?.cells.length],
  );
  const networkCellColors = useWizardTraceColors(networkCellKeepIds, []);
  const networkPairLabels: readonly [string, string] = config.network?.format === 'DB'
    ? ['dB', 'Ang']
    : config.network?.format === 'MA'
      ? ['Mag', 'Ang']
      : ['Re', 'Im'];
  const roles: ColumnRole[] = config.network
    ? headers.map((_, col): ColumnRole => (col === config.xCol ? 'x' : mappedNetworkCols.has(col) ? 'y' : 'skip'))
    : headers.map((_, col) => columnRole(config, col));
  const chipLabels: string[] | undefined = config.network
    ? headers.map((_, col) => {
      if (col === config.xCol) return 'Freq';
      for (const cell of config.network?.cells ?? []) {
        const name = `S${cell.row + 1}${cell.col + 1}`;
        if (cell.first === col) return `${name} ${networkPairLabels[0]}`;
        if (cell.second === col) return `${name} ${networkPairLabels[1]}`;
      }
      return '— skip';
    })
    : undefined;
  const names = config.network
    ? headers.map((header, col) => (col === config.xCol ? columnDisplayName(header, 'x', config) : header))
    : headers.map((header, col) => columnDisplayName(header, roles[col] ?? 'skip', config));
  const tableColors = config.network
    ? headers.map((_, col) => {
      const cells = config.network?.cells ?? [];
      const cellIdx = cells.findIndex(cell => cell.first === col || cell.second === col);
      return cellIdx >= 0 ? (networkCellColors[cellIdx] ?? 'var(--accent)') : undefined;
    })
    : colors;
  const previewCellIdx = config.network
    ? Math.max(0, config.network.cells.findIndex(cell => cell.row === 0 && cell.col === 0))
    : 0;
  const plotColors = config.network ? [networkCellColors[previewCellIdx] ?? 'var(--accent)'] : yColors;
  const networkMenu = config.network
    ? {
      network: config.network,
      onAssignFreq: (col: number) => setConfig(prev => {
        if (!prev.network) return prev;
        const cells = prev.network.cells
          .map(cell => ({
            ...cell,
            first: cell.first === col ? -1 : cell.first,
            second: cell.second === col ? -1 : cell.second,
          }))
          .filter(cell => cell.first >= 0 || cell.second >= 0);
        return { ...prev, xCol: col, network: { ...prev.network, cells } };
      }),
      onClearCol: (col: number) => setConfig(prev => {
        if (!prev.network) return prev;
        const xCol = prev.xCol === col ? -1 : prev.xCol;
        const cells = prev.network.cells
          .map(cell => ({
            ...cell,
            first: cell.first === col ? -1 : cell.first,
            second: cell.second === col ? -1 : cell.second,
          }))
          .filter(cell => cell.first >= 0 || cell.second >= 0);
        return { ...prev, xCol, network: { ...prev.network, cells } };
      }),
      onAssignSlot: (col: number, row: number, sCol: number, which: 'first' | 'second') => setConfig(prev => {
        if (!prev.network) return prev;
        const xCol = prev.xCol === col ? -1 : prev.xCol;
        const cleaned = prev.network.cells
          .map(cell => {
            if (cell.row === row && cell.col === sCol) return cell;
            return {
              ...cell,
              first: cell.first === col ? -1 : cell.first,
              second: cell.second === col ? -1 : cell.second,
            };
          })
          .filter(cell => cell.first >= 0 || cell.second >= 0);
        const existing = cleaned.find(cell => cell.row === row && cell.col === sCol);
        const otherSlot = which === 'first' ? (existing?.second ?? -1) : (existing?.first ?? -1);
        const nextFirst = which === 'first' ? col : (otherSlot === col ? -1 : otherSlot);
        const nextSecond = which === 'second' ? col : (otherSlot === col ? -1 : otherSlot);
        const others = cleaned.filter(cell => !(cell.row === row && cell.col === sCol));
        const cells = [...others, { row, col: sCol, first: nextFirst, second: nextSecond }].sort((a, b) => (a.row - b.row) || (a.col - b.col));
        return { ...prev, xCol, network: { ...prev.network, cells } };
      }),
    }
    : undefined;
  const traceNames = yCols.map(col => names[col] ?? `Column ${col + 1}`);
  const mappedCellNames = config.network?.cells.filter(cell => cell.first >= 0 && cell.second >= 0).map(networkCellName) ?? [];
  const unmappedCellNames = config.network ? unmappedNetworkCells(config.network) : [];
  const mainLabel = editing ? 'Apply' : config.network ? 'Import S-parameters' : `Add ${yCols.length} trace${yCols.length === 1 ? '' : 's'}`;
  const removedNames = removed.map(item => item.identity.header ?? `Column ${item.identity.index + 1}`);
  const removedText = removedNames.length === 0 ? null
    : `${listNames(removedNames)} ${removedNames.length === 1 ? 'is no longer a Y column: its trace' : 'are no longer Y columns: their traces'}${removedMarkers ? ` and ${removedMarkers} marker${removedMarkers === 1 ? '' : 's'}` : ''} will be removed.`;

  return (
    <div className="ui-dialog-backdrop">
      <div ref={dialogRef} className="ui-dialog iw-dialog" role="dialog" aria-modal="true" aria-labelledby="import-wizard-title" data-testid="import-wizard" tabIndex={-1}>
        <header className="iw-head">
          <h2 id="import-wizard-title" className="iw-title t-title">
            {editing ? 'Import settings' : 'Open'} <span className="iw-file" title={entry.fileName}>{entry.fileName}</span>
          </h2>
          {total > 1 && <span className="t-caption" data-testid="import-wizard-queue">File {position} of {total}</span>}
          <button type="button" className="iw-close" aria-label="Close" title="Cancel (Esc)" onClick={cancel}><Icon name="close" /></button>
        </header>

        <div className="iw-mode-bar" data-testid="import-wizard-mode-bar">
          <span className="t-label t-muted">Import as</span>
          <div className="iw-mode-switch">
            <Segmented
              label="Import mode"
              options={[
                { value: 'text', label: 'Table / CSV', title: 'Parse delimited CSV, TSV, or ASCII text columns' },
                { value: 'header', label: 'File Header (Scope / WAV / NPY)', title: 'Decode self-describing binary files (Keysight, Rigol, LeCroy, Tektronix, OWON, WAV, NumPy .npy)' },
                { value: 'raw', label: 'Raw Binary / IQ', title: 'Decode headerless or custom-framed binary streams, SDR IQ, or SA sweeps manually' },
              ]}
              value="text"
              onChange={mode => {
                if (mode === 'header') fileDispatch({ type: 'SWITCH_WIZARD_TO_BINARY', payload: { id: entry.id, mode: 'auto-scope' } });
                else if (mode === 'raw') fileDispatch({ type: 'SWITCH_WIZARD_TO_BINARY', payload: { id: entry.id, mode: 'raw' } });
              }}
            />
          </div>
          <span className="t-caption t-muted iw-mode-hint">Switch anytime without losing the file.</span>
        </div>

        <div className="iw-body">
          <WizardSettings
            config={config}
            maxSkipRows={Math.max(0, layout.lines.length - 1)}
            detected={{
              xLabel: detection.detectedXLabel,
              xUnit: detection.config.xUnit,
              score: detection.config.confidence,
              level: detection.confidenceLevel,
              reasons: detection.confidenceReasons,
            }}
            headers={headers}
            numeric={layout.numeric}
            onChange={setConfig}
            onLayout={updateLayout}
          />
          <div className="iw-main">
            <div className="iw-preview-head">
              <h3 className="t-section">Preview</h3>
              <span className="t-caption" data-testid="import-wizard-caption">{previewCaption(Math.min(rowLimit, Math.max(0, layout.lines.length - config.skipRows)), Math.max(0, layout.lines.length - config.skipRows), config.skipRows)}</span>
            </div>
            <WizardPreviewTable
              lines={layout.lines}
              separators={config}
              skipRows={config.skipRows}
              rowLimit={rowLimit}
              onShowMore={() => setRowLimit(prev => prev + PREVIEW_ROWS)}
              headers={headers}
              names={names}
              roles={roles}
              chipLabels={chipLabels}
              networkMenu={networkMenu}
              colors={tableColors}
              numeric={layout.numeric}
              onRole={(col, role) => setConfig(prev => setColumnRole(prev, col, role))}
            />
            <WizardPreviewPlot plot={plot} colors={plotColors} />
            {rangeText && (
              <div className="iw-plot-range t-readout" data-testid="import-wizard-range">{rangeText}</div>
            )}
            <div className="iw-result-row">
              {blocker ? <span /> : config.network ? (
                <p className="iw-result t-caption" data-testid="import-wizard-summary">
                  Will import {config.network.portCount}-port S-parameters ({mappedCellNames.join(', ')} mapped)
                  {unmappedCellNames.length > 0 && <span className="t-muted"> · {listNames(unmappedCellNames)} not mapped, imported as 0</span>}
                </p>
              ) : (
                <p className="iw-result t-caption" data-testid="import-wizard-summary">
                  Will {editing ? 'show' : 'create'} {yCols.length} trace{yCols.length === 1 ? '' : 's'}: <span className="t-card-title">{entry.fileName}</span>
                  {traceNames.map((name, index) => <span key={`${name}-${index}`}> · {name}</span>)}
                </p>
              )}
              <span className="t-caption" data-testid="import-wizard-plot-caption">{plotCaption(numericTable)}</span>
            </div>
            {editing && <MessageBar status="info">Traces whose column still exists keep their colour, markers and pane.</MessageBar>}
            {editing && removedText && <MessageBar status="warning">{removedText}</MessageBar>}
          </div>
        </div>

        <footer className="iw-foot">
          {!editing && others.length > 0 && (
            <label className="iw-check t-label">
              <input type="checkbox" checked={applyToOthers} onChange={event => setApplyToOthers(event.target.checked)} />
              Use these settings for the other {others.length === 1 ? 'file' : `${others.length} files`}
            </label>
          )}
          <span className="iw-spacer" />
          {blocker && <span className="iw-blocker t-caption" data-testid="import-wizard-blocker">{blocker}</span>}
          {!editing && total > 1 && <Btn onClick={skipFile}>Skip file</Btn>}
          <Btn onClick={cancel} title="Esc">Cancel</Btn>
          <Btn variant="solid" onClick={() => void confirm()} disabled={!!blocker} title="Enter" data-testid="import-wizard-confirm">{mainLabel}</Btn>
        </footer>
      </div>
    </div>
  );
}
