import React from 'react';
import { shortcutText } from '../../domain/shortcuts';
import type { AxisScale, ChartAxesSettings, PaneSettings, TableSettings } from '../../types/pane';
import { DEFAULT_EYE_SETTINGS, DEFAULT_POLAR_SETTINGS } from '../../types/pane';
import type { PolarSettings } from '../../types/pane';
import type { PolarRadius } from '../../domain/polar';
import type { TableVisibleRange } from '../../domain/table-view';
import type { SmithSettings } from '../../types/pane';
import type { SymbolSetting } from '../../domain/trace-palette';
import { usePaneDispatch } from '../../stores/pane-store';
import { appPreferencesKey, readAppPreferences } from '../settings/app-preferences';
import { Btn } from '../shared/Btn';
import { PopoverAt, Select, Tooltip } from '../shared/Controls';
import { ChartTypeTiles, PaneTypeMenu } from '../panes/PaneTypeMenu';
import type { TypeChangePlan } from '../panes/PaneTypeMenu';
import type { PickerTile, PickerTileId } from '../panes/PaneTypePicker';
import { SlidersIcon } from './PaneHeader';
import { AxisRangeControls } from './AxisRangeControls';
import { applyAxisMin, applyAxisMax, formatAxisBound } from '../../domain/chart/axis-range';
import type { AxisRange } from '../../domain/chart/axis-range';
import { EditableValue } from '../shared/EditableValue';
import { Menu } from '../left-panel/Menu';
import { ParamSelect } from '../analysis/kit/Analysis';
import type { EyeShading } from '../../domain/analysis/eye/colour-maps';
import type { EyePaneChrome } from '../panes/EyePane';
import './pane-chrome.css';

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="pset-section">
      <div role="heading" aria-level={3} className="pset-head t-section">{title}</div>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="pset-row">
      <span className="pset-label t-label">{label}</span>
      <div className="pset-controls">{children}</div>
    </div>
  );
}

function Chip({ on, label, onToggle, testId, disabled, title }: { on: boolean; label: string; onToggle: () => void; testId?: string; disabled?: boolean; title?: string }) {
  return <Btn variant="chip" small active={on} aria-pressed={on} data-testid={testId} disabled={disabled} title={title} onClick={onToggle}>{label}</Btn>;
}

function NumInput({ label, value, min, max, step, onChange }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void }) {
  const [raw, setRaw] = React.useState(String(value));
  const [invalid, setInvalid] = React.useState(false);
  React.useEffect(() => { setRaw(String(value)); setInvalid(false); }, [value]);
  const tryCommit = (s: string) => {
    const n = parseFloat(s);
    if (!isFinite(n) || n < min || n > max) { setInvalid(true); return; }
    setInvalid(false); onChange(n);
  };
  const commit = (s: string) => {
    const n = parseFloat(s);
    if (!isFinite(n)) { setInvalid(true); return; }
    const clamped = Math.min(max, Math.max(min, n));
    setInvalid(false); setRaw(String(clamped)); onChange(clamped);
  };
  return (
    <input type="number" className="pset-num t-readout" aria-label={label} aria-invalid={invalid || undefined} value={raw} min={min} max={max} step={step}
      onChange={e => { setRaw(e.target.value); tryCommit(e.target.value); }}
      onBlur={e => commit(e.target.value)}
      onKeyDown={e => { if (e.key === 'Enter') commit(e.currentTarget.value); }} />
  );
}

/** Trace symbols is an app preference (Settings › Colours); it is repeated here because it changes what a pane shows. */
function useTraceSymbolSetting(): [SymbolSetting, (value: SymbolSetting) => void] {
  const [value, setValue] = React.useState<SymbolSetting>(() => readAppPreferences().traceSymbols);
  React.useEffect(() => {
    const update = () => setValue(readAppPreferences().traceSymbols);
    window.addEventListener('mergen-preferences', update);
    return () => window.removeEventListener('mergen-preferences', update);
  }, []);
  const change = (next: SymbolSetting) => {
    try { localStorage.setItem(appPreferencesKey, JSON.stringify({ ...readAppPreferences(), traceSymbols: next })); } catch { /* private mode: the choice lasts for this session */ }
    setValue(next);
    window.dispatchEvent(new Event('mergen-preferences'));
  };
  return [value, change];
}

export interface PaneAxes {
  /** "200 k/div". */
  readonly x: string;
  readonly y: string;
  readonly xDomain: AxisRange | null;
  readonly yDomain: AxisRange | null;
  readonly xUnit: string | null;
  readonly yUnit: string | null;
  readonly effectiveXScale: AxisScale;
  readonly effectiveYScale: AxisScale;
  readonly onSetXRange: (range: AxisRange) => void;
  readonly onSetYRange: (range: AxisRange) => void;
  readonly onFitX: () => void;
  readonly onFitY: () => void;
  readonly values: ChartAxesSettings;
  readonly xReason?: string;
  readonly yReason?: string;
  readonly xRange: string;
  readonly suggestLog: boolean;
  readonly hasPhase: boolean;
  readonly gainMode: ChartAxesSettings['gain'] | null;
  readonly canDisplayUiAsPs?: boolean;
  readonly onChange: (values: ChartAxesSettings) => void;
}

export function AxisScaleChoices({ axis, axes }: { axis: 'x' | 'y'; axes: PaneAxes }) {
  const reason = axis === 'x' ? axes.xReason : axes.yReason;
  return <div role="group" aria-label={`${axis.toUpperCase()} scale`}>
    {(['linear', 'log'] as const).map((value: AxisScale) => {
      const label = value === 'linear' ? 'Linear' : 'Log';
      const selected = axes.values[axis] === value && !(value === 'log' && reason);
      const button = <Btn key={value} variant="slate" small disabled={value === 'log' && !!reason}
        active={selected} aria-pressed={selected}
        onClick={() => axes.onChange({ ...axes.values, [axis]: value })}>{label}</Btn>;
      return value === 'log' && reason ? <Tooltip key={value} text={reason}>{button}</Tooltip> : button;
    })}
  </div>;
}
/** Table panes: the Table section (Range). */
export interface PaneTableOptions {
  readonly settings: TableSettings;
  readonly visible: TableVisibleRange;
}
export interface PaneActions {
  /** Results pane only: copy results text matching the card's "Copy results". */
  readonly onCopyResults?: (() => void) | null;
  /** Image actions; null when the pane has no traces. */
  readonly onCopyImage: (() => void) | null;
  readonly onDownloadImage: (() => void) | null;
  readonly onDownloadSvg: (() => void) | null;
  /** Null when the pane has no traces, and for Table panes (they export as an image or CSV). */
  readonly onCopyLatex: (() => void) | null;
  /** "Export…": the export dialog for this pane. */
  readonly onExportOptions: (() => void) | null;
  /** CSV of the pane's traces; null when the pane has nothing to export. */
  readonly onExportData: (() => void) | null;
  /** Null when this is the only pane. */
  readonly onClose: (() => void) | null;
}

/**
 * The one pane button (it replaces the old ⚙ and ⋯ pair). Sections, in order: Chart type, Display, Axes;
 * then a row of actions: Copy image · Download image · Download SVG · Copy as LaTeX · Export data (CSV)… · Export… · Close pane. Changes apply at once; there is no OK.
 */
export function PaneSettingsPopover({
  paneId, settings, sections, paneName, current, tiles, pending, anchor, onAnchorChange, onChoose, onConfirm, onCancel, contentRef, axes, onFit, actions, table = null, resolvedPolarRadius = 'linear', samplesDisabledReason, eyeShading, eyeChrome,
}: {
  paneId: string;
  settings: PaneSettings;
  sections: readonly string[];
  paneName: string;
  current: PickerTileId | 'eye';
  tiles: readonly PickerTile[];
  pending: TypeChangePlan | null;
  anchor: HTMLElement | null;
  onAnchorChange: (anchor: HTMLElement | null) => void;
  onChoose: (id: PickerTileId) => void;
  onConfirm: () => void;
  onCancel: () => void;
  contentRef: React.RefObject<HTMLDivElement | null>;
  /** Cartesian panes: per-axis scale and fit. Null when the pane has no axes to fit (empty, Smith). */
  axes: PaneAxes | null;
  /** Smith panes: fit the unit circle. */
  onFit: (() => void) | null;
  actions: PaneActions;
  table?: PaneTableOptions | null;
  resolvedPolarRadius?: PolarRadius;
  samplesDisabledReason?: string;
  eyeShading?: { value: EyeShading; onChange: (value: EyeShading) => void };
  eyeChrome?: EyePaneChrome;
}) {
  const paneDispatch = usePaneDispatch();
  const [shadingTrigger, setShadingTrigger] = React.useState<HTMLElement | null>(null);
  const patch = (p: Partial<PaneSettings>) => paneDispatch({ type: 'SET_PANE_SETTINGS', payload: { paneId, patch: p } });
  const [symbols, setSymbols] = useTraceSymbolSetting();
  const smith = current === 'smith';
  const polar = current === 'polar';
  const eye = settings.eye ?? DEFAULT_EYE_SETTINGS;
  const polarSettings = settings.polar ?? DEFAULT_POLAR_SETTINGS;
  const setPolar = (next: Partial<PolarSettings>) => patch({ polar: { ...polarSettings, ...next } });
  const manual = polarSettings.manual ?? { linearMax: 1, dbTop: 0, dbRange: 40 };
  const setTable = (p: Partial<TableSettings>) => { if (table) patch({ table: { ...table.settings, ...p } }); };
  const selectedShading = eyeChrome?.shadingOptions.find(option => option.value === eyeShading?.value);
  const closeShading = () => {
    setShadingTrigger(null);
    shadingTrigger?.focus();
  };
  const close = () => {
    setShadingTrigger(null);
    onAnchorChange(null);
  };

  return (
    <>
      <Btn variant="slate" small className="ph-settings" active={anchor !== null} aria-label="Pane settings" aria-haspopup="dialog" aria-expanded={anchor !== null} title="Pane settings"
        onClick={e => { e.stopPropagation(); if (anchor) close(); else onAnchorChange(e.currentTarget); }}>
        <SlidersIcon />
      </Btn>

      {anchor && <PopoverAt label={`${paneName} settings`} at={anchor} onClose={close}
        onEscape={shadingTrigger ? closeShading : undefined} keepAnchorVisible>
        <div ref={contentRef} className="pset" onClick={e => e.stopPropagation()}>
          {pending ? <PaneTypeMenu paneName={paneName} current={current} tiles={tiles} pending={pending} onChoose={onChoose} onConfirm={onConfirm} onCancel={onCancel} /> : <>
            <div className="pset-title t-title">{paneName}{current === 'eye' ? ' · Eye' : ' settings'}</div>

            {current !== 'eye' && <Section title="Chart type">
              <ChartTypeTiles paneName={paneName} current={current} tiles={tiles} onChoose={onChoose} />
            </Section>}

            {current === 'eye' && <>
              <Section title="Display">
                {eyeShading && eyeChrome && selectedShading && <>
                  <Row label="Shading">
                    <ParamSelect label="Shading" expanded={!!shadingTrigger} control={{
                      type: 'select', value: selectedShading.label, swatch: selectedShading.swatch,
                      onOpen: trigger => setShadingTrigger(shadingTrigger ? null : trigger),
                    }} />
                  </Row>
                  {shadingTrigger && <Menu label="Shading" checklist entries={eyeChrome.shadingOptions.map(({ value, ...option }) => ({
                    ...option, id: value, noteBelow: true, checked: eyeShading.value === value,
                    onSelect: () => {
                      if (eyeShading.value !== value) eyeShading.onChange(value);
                      closeShading();
                    },
                  }))} />}
                  <div className="pset-note t-caption">Same as the Eye diagram card.</div>
                </>}
                <Row label="Density">
                  {([['log', 'Log'], ['linear', 'Linear']] as const).map(([density, label]) =>
                    <Btn key={density} small variant="slate" active={eye.density === density} aria-pressed={eye.density === density}
                      onClick={() => patch({ eye: { ...eye, density } })}>{label}</Btn>)}
                </Row>
                <Row label="X axis">
                  {([['ui', 'UI'], ['time', 'Time']] as const).map(([xAxis, label]) =>
                    <Btn key={xAxis} small variant="slate" active={eye.xAxis === xAxis} aria-pressed={eye.xAxis === xAxis}
                      onClick={() => patch({ eye: { ...eye, xAxis } })}>{label}</Btn>)}
                </Row>
              </Section>
              <Section title="Overlay">
                <Row label="Show">
                  {([['opening', 'Opening'], ['crossings', 'Crossings'], ['mask', 'Mask'], ['legend', 'Legend'], ['berContour', 'BER contour']] as const).map(([key, label]) =>
                    <Chip key={key} label={label} on={eye.overlays[key]}
                      onToggle={() => eyeChrome?.toggleOverlay(key)} />)}
                </Row>
              </Section>
              <Section title="Range">
                <Row label="Y range">
                  {([['min', 'Y from', applyAxisMin], ['max', 'Y to', applyAxisMax]] as const).map(([key, label, apply]) =>
                    <React.Fragment key={key}>
                      {key === 'max' && <span className="axis-range-arrow t-caption" aria-hidden="true">→</span>}
                      <EditableValue label={label} disabled={!eyeChrome?.yRange}
                        value={eyeChrome?.yRange ? formatAxisBound(eyeChrome.yRange[key], eyeChrome.yUnit) : '—'}
                        onCommit={raw => {
                          if (!eyeChrome?.yRange) return 'No eye range';
                          const next = apply(eyeChrome.yRange, raw, 'linear', eyeChrome.yUnit);
                          if (!next.ok) return next.reason;
                          if (!Number.isFinite(next.range.max - next.range.min)) return 'Range is out of bounds';
                          eyeChrome.setYRange(next.range);
                          return null;
                        }} />
                    </React.Fragment>)}
                  <Btn small disabled={!eyeChrome?.yRange} onClick={() => eyeChrome?.setYRange(null)}>Fit</Btn>
                </Row>
              </Section>
            </>}

            {table && <Section title="Table">
              <Row label="Range">
                <Btn variant="slate" small active={table.settings.range === 'all' || !table.visible.available} aria-pressed={table.settings.range === 'all' || !table.visible.available} onClick={() => setTable({ range: 'all' })}>All</Btn>
                {table.visible.available
                  ? <Btn variant="slate" small active={table.settings.range === 'visible'} aria-pressed={table.settings.range === 'visible'} onClick={() => setTable({ range: 'visible' })}>Visible</Btn>
                  : <Tooltip text={table.visible.reason}><Btn variant="slate" small disabled aria-pressed={false}>Visible</Btn></Tooltip>}
              </Row>
              <div className="pset-note t-caption">{table.visible.available ? 'All is the default. Visible shows the linked charts’ X range.' : `All is the default. Visible: ${table.visible.reason.toLowerCase()}.`}</div>
            </Section>}

            {sections.includes('display') && <Section title="Display">
              <Row label="Show">
                {(() => {
                  const samplesDisabled = Boolean(samplesDisabledReason);
                  const chip = (
                    <Chip
                      on={settings.showSampleDots && !samplesDisabled}
                      label="Samples"
                      testId="sample-dots-toggle"
                      disabled={samplesDisabled}
                      title={samplesDisabledReason}
                      onToggle={() => patch({ showSampleDots: !settings.showSampleDots })}
                    />
                  );
                  return samplesDisabledReason ? <Tooltip text={samplesDisabledReason}>{chip}</Tooltip> : chip;
                })()}
                <Chip on={settings.showMarkers} label="Markers" onToggle={() => patch({ showMarkers: !settings.showMarkers })} />
                <Chip on={settings.showMarkerLabels} label="Marker tags" onToggle={() => patch({ showMarkerLabels: !settings.showMarkerLabels })} />
                {!smith && !polar && <Chip on={settings.showReferenceLines} label="Lines" onToggle={() => patch({ showReferenceLines: !settings.showReferenceLines })} />}
                {!smith && !polar && <Chip on={settings.showLineLabels} label="Line tags" onToggle={() => patch({ showLineLabels: !settings.showLineLabels })} />}
              </Row>
              <Row label="Trace symbols">
                {([['off', 'Off'], ['repeat', 'When colours repeat'], ['always', 'Always']] as const).map(([value, text]) =>
                  <Btn key={value} variant="slate" small active={symbols === value} aria-pressed={symbols === value} onClick={() => setSymbols(value)}>{text}</Btn>)}
              </Row>
              <div className="pset-note t-caption">Trace symbols apply to every pane.</div>

              {sections.includes('grid') && <>
                <Row label="Grid">
                  <Chip on={settings.gridMajor} label="Grid lines" onToggle={() => patch({ gridMajor: !settings.gridMajor })} />
                  <Select aria-label="Grid line style" value={settings.gridDashStyle} onChange={e => patch({ gridDashStyle: e.target.value })}>
                    <option value="3 3">Dashed</option>
                    <option value="1 3">Dotted</option>
                    <option value="6 3">Long dash</option>
                    <option value="solid">Solid</option>
                  </Select>
                </Row>
                <Row label="Grid opacity">
                  <NumInput label="Grid opacity" value={settings.gridMajorOpacity} min={0} max={1} step={0.05} onChange={v => patch({ gridMajorOpacity: v })} />
                </Row>
                <Row label="Grid thickness">
                  <NumInput label="Grid thickness in pixels" value={settings.gridMajorThickness} min={0.5} max={5} step={0.5} onChange={v => patch({ gridMajorThickness: v })} />
                  <span className="t-caption">px</span>
                </Row>
              </>}

              {sections.includes('smith') && <>
                {([
                  ['Grid', 'grid', [['z', 'Z'], ['y', 'Y'], ['both', 'Z + Y']]],
                  ['Grid labels', 'labels', [['normalised', 'Normalised'], ['ohms', 'Ohms'], ['off', 'Off']]],
                  ['Direction', 'direction', [['chevrons', 'Chevrons + ends'], ['ends', 'Ends'], ['off', 'Off']]],
                ] as const).map(([label, key, options]) => <Row key={key} label={label}>
                  {options.map(([value, text]) => <Btn key={value} variant="slate" small active={settings.smith[key] === value} aria-pressed={settings.smith[key] === value} onClick={() => patch({ smith: { ...settings.smith, [key]: value } })}>{text}</Btn>)}
                </Row>)}
                <Row label="Outside range">
                  {(['hidden', 'faint'] as const).map(value => <Btn key={value} variant="slate" small active={(settings.smith.outside ?? 'hidden') === value} aria-pressed={(settings.smith.outside ?? 'hidden') === value} onClick={() => patch({ smith: { ...settings.smith, outside: value } })}>{value === 'hidden' ? 'Hidden' : 'Faint'}</Btn>)}
                </Row>
                <Row label="Readout">
                  {([['z', 'Z'], ['y', 'Y'], ['gamma', '|Γ|∠'], ['vswr', 'VSWR'], ['return-loss', 'RL']] as const).map(([value, label]) => {
                    const selected = settings.smith.readout.includes(value);
                    return <Chip key={value} on={selected} label={label} onToggle={() => {
                      const readout: SmithSettings['readout'] = selected ? settings.smith.readout.filter(field => field !== value) : [...settings.smith.readout, value];
                      patch({ smith: { ...settings.smith, readout } });
                    }} />;
                  })}
                </Row>
              </>}
            </Section>}

            {polar && <Section title="Polar">
              {([
                ['Radius', 'radius', [['auto', 'Auto'], ['linear', 'Linear'], ['db', 'dB']]],
                ['Angle 0°', 'zero', [['right', 'Right'], ['top', 'Top']]],
                ['Direction', 'direction', [['ccw', 'CCW'], ['cw', 'CW']]],
              ] as const).map(([label, key, options]) => <Row key={key} label={label}>
                {options.map(([value, text]) => <Btn key={value} variant="slate" small active={polarSettings[key] === value}
                  aria-pressed={polarSettings[key] === value} onClick={() => setPolar({ [key]: value })}>{text}</Btn>)}
              </Row>)}
              <Row label="Rings">
                <Btn variant="slate" small active={!polarSettings.manual} aria-pressed={!polarSettings.manual} onClick={() => setPolar({ manual: null })}>Auto</Btn>
                <Btn variant="slate" small active={!!polarSettings.manual} aria-pressed={!!polarSettings.manual} onClick={() => setPolar({ manual })}>Manual</Btn>
              </Row>
              {polarSettings.manual && (resolvedPolarRadius === 'db' ? <>
                <Row label="Top (dB)"><NumInput label="Top (dB)" min={-3000} max={3000} step={10} value={manual.dbTop}
                  onChange={dbTop => setPolar({ manual: { ...manual, dbTop } })} /></Row>
                <Row label="Range (dB)"><NumInput label="Range (dB)" min={1} max={1000} step={10} value={manual.dbRange}
                  onChange={dbRange => setPolar({ manual: { ...manual, dbRange } })} /></Row>
              </> : <Row label="Maximum"><NumInput label="Maximum radius" min={1e-15} max={1e15} step={0.1} value={manual.linearMax}
                onChange={linearMax => setPolar({ manual: { ...manual, linearMax } })} /></Row>)}
              {onFit && <Row label="View"><Btn small onClick={onFit}>Fit</Btn></Row>}
            </Section>}
            {!table && !polar && current !== 'eye' && current !== 'results' && <Section title="Axes">
              {axes ? <>
                <Row label="X scale"><AxisScaleChoices axis="x" axes={axes} />{axes.suggestLog && <span className="t-caption">Log suggested</span>}</Row>
                {axes.canDisplayUiAsPs && <Row label="X axis"><div role="group" aria-label="X axis">
                  {(['ui', 'ps'] as const).map(value => <Btn key={value} variant="slate" small
                    active={(axes.values.uiDisplay ?? 'ui') === value} aria-pressed={(axes.values.uiDisplay ?? 'ui') === value}
                    onClick={() => axes.onChange({ ...axes.values, uiDisplay: value })}>{value === 'ui' ? 'UI' : 'ps'}</Btn>)}
                </div></Row>}
                {axes.gainMode && <Row label="Gain display"><div role="group" aria-label="Gain display">
                  {(['db', 'linear'] as const).map(value => <Btn key={value} variant="slate" small
                    active={axes.gainMode === value} aria-pressed={axes.gainMode === value}
                    onClick={() => axes.onChange({ ...axes.values, gain: value })}>{value === 'db' ? 'Decibels' : 'Power ratio'}</Btn>)}
                </div></Row>}
                <Row label={axes.gainMode ? 'Y spacing' : 'Y scale'}><AxisScaleChoices axis="y" axes={axes} /></Row>
                {axes.hasPhase && <Row label="Phase">{(['wrapped', 'unwrapped'] as const).map(value =>
                  <Btn key={value} variant="slate" small active={axes.values.phase === value} aria-pressed={axes.values.phase === value}
                    onClick={() => axes.onChange({ ...axes.values, phase: value })}>{value === 'wrapped' ? 'Wrapped' : 'Unwrapped'}</Btn>)}</Row>}
                <AxisRangeControls
                  x={{
                    domain: axes.xDomain,
                    scale: axes.effectiveXScale,
                    unit: axes.xUnit,
                    perDiv: axes.x,
                    onSetRange: axes.onSetXRange,
                    onFit: axes.onFitX,
                  }}
                  y={{
                    domain: axes.yDomain,
                    scale: axes.effectiveYScale,
                    unit: axes.yUnit,
                    perDiv: axes.y,
                    onSetRange: axes.onSetYRange,
                    onFit: axes.onFitY,
                  }}
                />
                <div className="pset-note t-caption">Click any value to edit, or right-drag a box on the chart.</div>
              </> : onFit ? <Row label="View"><Btn small onClick={onFit}>Fit the unit circle</Btn></Row>
                : <div className="pset-note t-caption">Add a trace to this pane to set its axes.</div>}
            </Section>}

            <div className="pset-actions" role="group" aria-label={`${paneName} actions`}>
              {actions.onCopyResults && (
                <Btn small title="Copy results" onClick={() => { close(); actions.onCopyResults?.(); }}>Copy results</Btn>
              )}
              {([
                ['Copy image', `Copy image (${shortcutText('copy-image')})`, actions.onCopyImage],
                ['Download image', `Download image (${shortcutText('download-image')})`, actions.onDownloadImage],
                ['Download SVG', 'Download this pane as an SVG file', actions.onDownloadSvg],
                ['Copy as LaTeX', 'Copy a pgfplots figure of this pane', actions.onCopyLatex],
                ['Export data (CSV)…', 'Choose panes and export their traces as CSV', actions.onExportData],
                ['Export…', `Export… (${shortcutText('export')})`, actions.onExportOptions],
              ] as const).filter(([label]) => current !== 'eye' || label === 'Copy image' || label === 'Download image' || label === 'Export…').map(([label, title, run]) => run
                ? <Btn key={label} small title={title} onClick={() => { close(); run(); }}>{label}</Btn>
                : <Tooltip key={label} text={label === 'Copy as LaTeX' && polar ? 'Not available for Polar panes yet' : label === 'Copy as LaTeX' && current === 'results' ? 'Choose CSV or an image for a Results pane' : label === 'Copy as LaTeX' && actions.onCopyImage ? 'Table panes export as an image or CSV' : 'This pane has nothing to export'}><Btn small disabled>{label}</Btn></Tooltip>)}
              <span className="pset-actions__gap" />
              {actions.onClose
                ? <Btn small className="pset-close" onClick={() => { close(); actions.onClose?.(); }}>{current === 'eye' ? 'Close eye' : 'Close pane'}</Btn>
                : <Tooltip text="The last pane stays open"><Btn small className="pset-close" disabled>Close pane</Btn></Tooltip>}
            </div>
          </>}
        </div>
      </PopoverAt>}
    </>
  );
}
