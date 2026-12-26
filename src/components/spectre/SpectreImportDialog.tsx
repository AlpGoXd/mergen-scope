// ============================================================================
// Mergen Scope — "Open simulation results" Dialog (Cadence Spectre / Nutmeg)
// ============================================================================
// UI-only component using shared controls, tokens, and text roles. All search,
// budget, decoding, and trace conversion logic lives in src/domain/parsers/spectre/.
// ============================================================================

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  buildSpectreParsedFile,
  filterSpectreSignals,
  MAX_SELECTED_SIGNALS,
  readSpectreSignals,
  SPECTRE_SIGNAL_RENDER_CAP,
  summarizeSpectreSelection,
  toggleSelectShownSignals,
} from '../../domain/parsers/spectre';
import type {
  SpectreAnalysisEntry,
  SpectreComplexDisplay,
} from '../../domain/parsers/spectre';
import { formatBytes } from '../../domain/point-budget';
import { sameNameText, warnHugeFileText, warnLargeFileText, warnManySignalsText } from '../../domain/confirm-text';
import { REFUSE_BYTES } from '../../domain/file-size-policy';
import { copyName } from '../../domain/open-files-plan';
import type { OpenChoice } from '../../types/open-files-plan';
import { useAggregateWorkspace } from '../../stores/aggregate-workspace-store';
import { useAsk } from '../../stores/dialog-store';
import { usePaneLimit } from '../../stores/pane-store';
import { useOptionalSpectreImportActions, useOptionalSpectreImportSession } from '../../stores/spectre-import-store';
import type { SpectreImportSession } from '../../stores/spectre-import-store';
import { Btn } from '../shared/Btn';
import { Icon, MessageBar, Segmented } from '../shared/Controls';
import '../wizard/import-wizard.css';
import './spectre-dialog.css';

const COMPLEX_SHOW_OPTIONS: readonly {
  readonly value: SpectreComplexDisplay;
  readonly label: string;
  readonly title: string;
}[] = [
  { value: "mag-db", label: "Magnitude (dB)", title: "Plot 20·log10(|z|) in dBV (for voltages) or dB" },
  { value: "phase", label: "Phase", title: "Plot phase angle in degrees (−180° to 180°)" },
  { value: "mag-db-phase", label: "Mag (dB) + Phase", title: "Create both magnitude (dB) and phase (Degrees) traces" },
  { value: "re-im", label: "Real + Imag", title: "Create separate real and imaginary traces" },
];

let spectreImportSeq = 0;
function nextSpectreFileId(): string {
  spectreImportSeq += 1;
  return `spectre-${Date.now()}-${spectreImportSeq}`;
}

function formatCount(n: number): string {
  return n.toLocaleString("en-US");
}

function defaultAnalysisId(entries: readonly SpectreAnalysisEntry[]): string {
  const firstOpenable = entries.find((e) => e.openable);
  return firstOpenable?.id ?? entries[0]?.id ?? "";
}

export interface SpectreResultsDialogViewProps {
  readonly session: SpectreImportSession;
  readonly onClose: () => void;
  readonly onCommit: (
    entry: SpectreAnalysisEntry,
    selectedNames: readonly string[],
    complexDisplay: SpectreComplexDisplay,
    isCancelled: () => boolean,
  ) => Promise<{ readonly ok: true } | { readonly ok: false; readonly error?: string }>;
}

/**
 * Stateless-store-free presentation & interaction dialog, directly testable in jsdom.
 */
export function SpectreResultsDialogView({
  session,
  onClose,
  onCommit,
}: SpectreResultsDialogViewProps) {
  const titleId = useId();
  const blockerId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const [activeId, setActiveId] = useState<string>(() => defaultAnalysisId(session.entries));
  const [query, setQuery] = useState("");
  const [selectedByAnalysis, setSelectedByAnalysis] = useState<Readonly<Record<string, readonly string[]>>>({});
  const [complexDisplay, setComplexDisplay] = useState<SpectreComplexDisplay>("mag-db");
  const [focusedRowIdx, setFocusedRowIdx] = useState(0);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const cancelTokenRef = useRef(0);

  const activeEntry = useMemo(
    () => session.entries.find((e) => e.id === activeId) ?? session.entries[0] ?? null,
    [session.entries, activeId],
  );

  const allSignals = activeEntry?.info?.signals ?? [];
  const supportedSignals = useMemo(
    () => allSignals.filter((s) => s.supported),
    [allSignals],
  );
  const skippedSignalCount = allSignals.length - supportedSignals.length;

  const matchingSignals = useMemo(
    () => filterSpectreSignals(supportedSignals, query),
    [supportedSignals, query],
  );
  const shownSignals = useMemo(
    () => matchingSignals.slice(0, SPECTRE_SIGNAL_RENDER_CAP),
    [matchingSignals],
  );
  const hiddenMatchCount = Math.max(0, matchingSignals.length - shownSignals.length);

  const selectedList = activeEntry ? (selectedByAnalysis[activeEntry.id] ?? []) : [];
  const selectedSet = useMemo(() => new Set(selectedList), [selectedList]);

  const summary = useMemo(
    () => summarizeSpectreSelection(
      supportedSignals,
      selectedSet,
      activeEntry?.pointCount ?? null,
      complexDisplay,
    ),
    [supportedSignals, selectedSet, activeEntry?.pointCount, complexDisplay],
  );

  const allShownSelected = useMemo(
    () => shownSignals.length > 0 && shownSignals.every((s) => selectedSet.has(s.name)),
    [shownSignals, selectedSet],
  );

  useEffect(() => {
    setFocusedRowIdx((prev) => (shownSignals.length === 0 ? 0 : Math.min(prev, shownSignals.length - 1)));
  }, [shownSignals.length]);

  useEffect(() => {
    if (activeEntry?.openable) {
      searchRef.current?.focus();
    } else {
      dialogRef.current?.focus();
    }
  }, [session.id]);

  const setActiveSelected = useCallback((next: Set<string>) => {
    if (!activeEntry) return;
    setSelectedByAnalysis((prev) => ({
      ...prev,
      [activeEntry.id]: Array.from(next),
    }));
  }, [activeEntry]);

  const toggleSignal = useCallback((name: string) => {
    if (busy || !activeEntry?.openable) return;
    setErrorText(null);
    const next = new Set(selectedSet);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setActiveSelected(next);
  }, [busy, activeEntry?.openable, selectedSet, setActiveSelected]);

  const handleToggleAllShown = useCallback(() => {
    if (busy || !activeEntry?.openable) return;
    setErrorText(null);
    setActiveSelected(toggleSelectShownSignals(selectedSet, shownSignals));
  }, [busy, activeEntry?.openable, selectedSet, shownSignals, setActiveSelected]);

  const handleClearSelection = useCallback(() => {
    if (busy || !activeEntry) return;
    setErrorText(null);
    setActiveSelected(new Set());
  }, [busy, activeEntry, setActiveSelected]);

  const selectAnalysis = useCallback((entry: SpectreAnalysisEntry) => {
    if (busy || !entry.openable) return;
    setActiveId(entry.id);
    setQuery("");
    setFocusedRowIdx(0);
    setErrorText(null);
  }, [busy]);

  const blocker = useMemo<string | null>(() => {
    if (busy) return "Reading signals…";
    if (!activeEntry) return "No analysis available";
    if (!activeEntry.openable) return activeEntry.disabledReason ?? "This analysis cannot be opened";
    if (summary.selectedSignals === 0) return "Select at least one signal to open";
    return null;
  }, [busy, activeEntry, summary.selectedSignals]);

  const handleCancel = useCallback(() => {
    if (busy) {
      cancelTokenRef.current += 1;
      setBusy(false);
      setErrorText("Cancelled reading signals.");
      return;
    }
    onClose();
  }, [busy, onClose]);

  const handleConfirm = useCallback(async () => {
    if (blocker || !activeEntry || !activeEntry.openable) return;
    const token = cancelTokenRef.current + 1;
    cancelTokenRef.current = token;
    const isCancelled = () => cancelTokenRef.current !== token;

    setBusy(true);
    setErrorText(null);
    // Yield a frame so the busy state renders before heavy decoding starts.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    if (isCancelled()) return;

    const result = await onCommit(activeEntry, selectedList, complexDisplay, isCancelled);
    if (isCancelled()) return;

    setBusy(false);
    if (!result.ok) {
      if (result.error) setErrorText(result.error);
      return;
    }
    onClose();
  }, [blocker, activeEntry, selectedList, complexDisplay, onCommit, onClose]);

  const confirmRef = useRef(handleConfirm);
  confirmRef.current = handleConfirm;
  const cancelRef = useRef(handleCancel);
  cancelRef.current = handleCancel;

  const handleDialogKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelRef.current();
      return;
    }
    if (event.key === "Enter") {
      const target = event.target;
      if (target instanceof HTMLButtonElement) return;
      event.preventDefault();
      if (!blocker) void confirmRef.current();
    }
  };

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" && shownSignals.length > 0) {
      event.preventDefault();
      setFocusedRowIdx(0);
      listRef.current?.focus();
    }
  };

  const handleListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (shownSignals.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setFocusedRowIdx((i) => Math.min(shownSignals.length - 1, i + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setFocusedRowIdx((i) => Math.max(0, i - 1));
    } else if (event.key === "Home") {
      event.preventDefault();
      setFocusedRowIdx(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setFocusedRowIdx(shownSignals.length - 1);
    } else if (event.key === " " || event.key === "Spacebar") {
      event.preventDefault();
      const sig = shownSignals[focusedRowIdx];
      if (sig) toggleSignal(sig.name);
    }
  };

  const openButton = (
    <Btn
      variant="solid"
      disabled={blocker !== null}
      onClick={() => void handleConfirm()}
      data-testid="spectre-open-confirm"
      aria-describedby={blocker && !busy ? blockerId : undefined}
      title={blocker ?? "Enter"}
    >
      {busy ? "Reading…" : "Open"}
    </Btn>
  );

  return (
    <div className="ui-dialog-backdrop">
      <div
        ref={dialogRef}
        className="ui-dialog sp-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="spectre-import-dialog"
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
      >
        <header className="iw-head">
          <h2 id={titleId} className="iw-title t-title">
            Open simulation results{" "}
            <span className="iw-file" title={session.sourceLabel}>
              {session.sourceLabel}
            </span>
          </h2>
          <button
            type="button"
            className="iw-close"
            aria-label="Close"
            title="Cancel (Esc)"
            onClick={handleCancel}
          >
            <Icon name="close" />
          </button>
        </header>

        <div className="sp-body">
          {/* Left: analyses */}
          <aside className="sp-analyses" aria-label="Analyses">
            <div className="sp-analyses-head">
              <h3 className="t-section">Analyses</h3>
              <span className="t-caption">{session.entries.length}</span>
            </div>
            <div className="sp-analysis-list" role="listbox" aria-label="Simulation analyses" data-testid="spectre-analysis-list">
              {session.entries.map((entry) => {
                const selected = entry.id === activeEntry?.id;
                const disabled = !entry.openable;
                const metaParts: string[] = [];
                if (entry.pointCount !== null) {
                  metaParts.push(`${formatCount(entry.pointCount)} pts`);
                }
                if (entry.signalCount !== null) {
                  metaParts.push(`${formatCount(entry.signalCount)} ${entry.signalCount === 1 ? "signal" : "signals"}`);
                }
                return (
                  <button
                    key={entry.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    aria-disabled={disabled || undefined}
                    className={`sp-analysis-item${selected ? " is-selected" : ""}`}
                    data-testid={`spectre-analysis-${entry.id}`}
                    onClick={() => selectAnalysis(entry)}
                  >
                    <div className="sp-analysis-top">
                      <span className="sp-analysis-name t-card-title" title={entry.displayName}>
                        {entry.displayName}
                      </span>
                      <span className="sp-analysis-type t-caption">{entry.analysisType}</span>
                    </div>
                    {metaParts.length > 0 && (
                      <span className="sp-analysis-meta t-caption">
                        {metaParts.join(" · ")}
                      </span>
                    )}
                    {disabled && entry.disabledReason && (
                      <span className="sp-analysis-reason t-caption">{entry.disabledReason}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Right: signals */}
          <section className="sp-signals" aria-label="Signals">
            {activeEntry && !activeEntry.openable ? (
              <MessageBar status="warning">
                {activeEntry.disabledReason ?? "This analysis cannot be opened."}
              </MessageBar>
            ) : (
              <>
                <div className="sp-controls">
                  <input
                    ref={searchRef}
                    type="search"
                    className="sp-search t-label"
                    placeholder="Search signals…"
                    aria-label="Search signals"
                    data-testid="spectre-signal-search"
                    value={query}
                    disabled={busy}
                    onChange={(event) => {
                      setQuery(event.target.value);
                      setFocusedRowIdx(0);
                    }}
                    onKeyDown={handleSearchKeyDown}
                  />
                  <Btn
                    small
                    disabled={busy || shownSignals.length === 0}
                    onClick={handleToggleAllShown}
                    data-testid="spectre-select-all-shown"
                  >
                    {allShownSelected ? "Unselect shown" : "Select all shown"}
                  </Btn>
                  {summary.selectedSignals > 0 && (
                    <Btn small disabled={busy} onClick={handleClearSelection}>
                      Clear
                    </Btn>
                  )}
                </div>

                {activeEntry?.info?.hasComplexSignals && (
                  <div className="sp-show-row" data-testid="spectre-complex-show">
                    <span className="t-label t-muted">Show</span>
                    <Segmented
                      label="Show complex signals as"
                      options={COMPLEX_SHOW_OPTIONS}
                      value={complexDisplay}
                      onChange={(val) => {
                        if (!busy) setComplexDisplay(val);
                      }}
                    />
                  </div>
                )}

                <div className="sp-list-meta">
                  <span className="t-caption" data-testid="spectre-signal-match-count">
                    {query.trim()
                      ? `${formatCount(matchingSignals.length)} of ${formatCount(supportedSignals.length)} signals match`
                      : `${formatCount(supportedSignals.length)} ${supportedSignals.length === 1 ? "signal" : "signals"}`}
                    {skippedSignalCount > 0 && ` · ${formatCount(skippedSignalCount)} non-scalar skipped`}
                  </span>
                  {activeEntry?.description && (
                    <span className="t-caption" title={activeEntry.description}>
                      {activeEntry.description}
                    </span>
                  )}
                </div>

                {errorText && <MessageBar status="danger">{errorText}</MessageBar>}
                {summary.overLimit && (
                  <MessageBar status="warning">
                    More than {MAX_SELECTED_SIGNALS} signals selected: the app may get slow.
                  </MessageBar>
                )}

                <div
                  ref={listRef}
                  className="sp-signal-list"
                  role="listbox"
                  aria-label="Signals"
                  aria-multiselectable="true"
                  aria-activedescendant={shownSignals[focusedRowIdx] ? `sp-sig-${focusedRowIdx}` : undefined}
                  tabIndex={0}
                  data-testid="spectre-signal-list"
                  onKeyDown={handleListKeyDown}
                >
                  {shownSignals.length === 0 ? (
                    <div className="sp-list-empty t-caption">
                      {supportedSignals.length === 0
                        ? "No supported signals in this analysis."
                        : "No signals match your search."}
                    </div>
                  ) : (
                    shownSignals.map((sig, idx) => {
                      const checked = selectedSet.has(sig.name);
                      const focused = idx === focusedRowIdx;
                      return (
                        <div
                          key={sig.name}
                          id={`sp-sig-${idx}`}
                          role="option"
                          aria-selected={checked}
                          aria-disabled={busy || undefined}
                          className={`sp-signal-row${focused ? " is-focused" : ""}`}
                          data-testid={`spectre-signal-row-${sig.name}`}
                          title={sig.name}
                          onClick={() => {
                            setFocusedRowIdx(idx);
                            toggleSignal(sig.name);
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={busy}
                            tabIndex={-1}
                            aria-label={sig.name}
                            onChange={() => {}}
                          />
                          <span className="sp-signal-name t-readout">{sig.name}</span>
                          {sig.unit && <span className="sp-signal-unit t-caption">{sig.unit}</span>}
                        </div>
                      );
                    })
                  )}
                  {hiddenMatchCount > 0 && (
                    <div className="sp-list-cap t-caption" data-testid="spectre-signal-cap">
                      Showing first {formatCount(shownSignals.length)} of {formatCount(matchingSignals.length)} matching signals ({formatCount(hiddenMatchCount)} more match — type to filter).
                    </div>
                  )}
                </div>
              </>
            )}
          </section>
        </div>

        <footer className="iw-foot">
          <div className="sp-footer-summary" data-testid="spectre-footer-summary">
            <span className="t-caption">
              {summary.selectedSignals === 0
                ? "0 signals selected"
                : `${formatCount(summary.selectedSignals)} ${summary.selectedSignals === 1 ? "signal" : "signals"}`}
              {summary.traceCount !== summary.selectedSignals && summary.selectedSignals > 0
                ? ` (${formatCount(summary.traceCount)} traces)`
                : ""}
              {summary.totalPoints !== null && summary.selectedSignals > 0
                ? ` · ${formatCount(summary.totalPoints)} pts`
                : ""}
            </span>
            {summary.budget && summary.budget.level !== "ok" && summary.selectedSignals > 0 && (
              <span
                className={`sp-budget-note t-caption${summary.budget.level === "exceeds-tab" ? " is-danger" : ""}`}
                data-testid="spectre-budget-warning"
              >
                <Icon name={summary.budget.level === "exceeds-tab" ? "error" : "warning"} />
                <span>
                  {summary.budget.level === "exceeds-tab"
                    ? `Very large selection (~${formatBytes(summary.budget.estimatedBytes)}) — select fewer signals`
                    : `Large selection (~${formatBytes(summary.budget.estimatedBytes)})`}
                </span>
              </span>
            )}
          </div>
          <span className="iw-spacer" />
          {blocker && !busy && (
            <span id={blockerId} className="iw-blocker t-caption" data-testid="spectre-open-blocker">
              {blocker}
            </span>
          )}
          <Btn onClick={handleCancel} title="Esc">
            Cancel
          </Btn>
          {openButton}
        </footer>
      </div>
    </div>
  );
}

/** Connected modal mounted once in App.tsx. */
export function SpectreImportModal() {
  const session = useOptionalSpectreImportSession();
  const spectreActions = useOptionalSpectreImportActions();
  const workspace = useAggregateWorkspace();
  const ask = useAsk();
  const { maxGrid } = usePaneLimit();
  const stateRef = useRef(workspace.state);
  stateRef.current = workspace.state;
  const maxGridRef = useRef(maxGrid);
  maxGridRef.current = maxGrid;

  const handleCommit = useCallback(async (
    entry: SpectreAnalysisEntry,
    selectedNames: readonly string[],
    complexDisplay: SpectreComplexDisplay,
    isCancelled: () => boolean,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly error?: string }> => {
    if (!entry.info || !session) {
      return { ok: false, error: "This analysis cannot be opened." };
    }

    if (selectedNames.length > MAX_SELECTED_SIGNALS) {
      const answer = await ask(warnManySignalsText(selectedNames.length, MAX_SELECTED_SIGNALS));
      if (isCancelled() || answer !== "confirm") return { ok: false };
    }

    if (entry.largeFileWarning) {
      const warn = entry.file.size > REFUSE_BYTES ? warnHugeFileText : warnLargeFileText;
      const answer = await ask(warn(entry.file.name, entry.file.size));
      if (isCancelled() || answer !== "confirm") {
        return { ok: false };
      }
    }

    let buffer: ArrayBuffer;
    try {
      buffer = await entry.file.readAll();
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Could not read simulation file." };
    }
    if (isCancelled()) return { ok: false };

    let decoded: ReturnType<typeof readSpectreSignals>;
    try {
      decoded = readSpectreSignals(buffer, entry.info, selectedNames);
    } catch {
      // The browser's own ceiling: a text result past about 512 MB, or out of memory.
      return { ok: false, error: "The browser could not hold this result. Select fewer signals, or save it as PSF binary." };
    }
    if (isCancelled()) return { ok: false };
    if (!decoded.ok) {
      return { ok: false, error: decoded.error };
    }

    const built = buildSpectreParsedFile({
      fileName: entry.openFileName,
      analysis: entry.info,
      decoded,
      complexDisplay,
      sweptParams: entry.sweptParams,
      logHeaderProps: entry.logHeaderProps,
    });
    if (!built.ok) {
      return { ok: false, error: built.error };
    }

    // Standard same-name question (replace matches traces by signal name, or keep both).
    const existingFiles = stateRef.current.files.files;
    const names = new Set(existingFiles.map((f) => f.fileName));
    let choice: OpenChoice | undefined;
    let expectedFileId: string | undefined;
    if (names.has(entry.openFileName)) {
      const answer = await ask(sameNameText(entry.openFileName, copyName(entry.openFileName, names)));
      if (isCancelled() || answer === "cancel") return { ok: false };
      choice = answer === "confirm" ? "replace" : "copy";
      if (choice === "replace") {
        const existing = existingFiles.find((f) => f.fileName === entry.openFileName);
        if (existing) expectedFileId = String(existing.id);
      }
    }

    workspace.historyDispatch({
      type: "change",
      toastMessage: [`Opened ${entry.openFileName}`, built.parsed.meta["Import warning"]].filter((part) => typeof part === "string").join(". "),
      toastKind: "opened",
      command: {
        slice: "open-data",
        inputs: [{
          id: nextSpectreFileId(),
          name: entry.openFileName,
          text: built.summaryText,
          parsed: built.parsed,
          choice,
          expectedFileId,
        }],
        targetPaneId: session.targetPaneId,
        drop: session.drop,
        maxGrid: maxGridRef.current,
      },
    });
    return { ok: true };
  }, [ask, session, workspace]);

  if (!session || !spectreActions) return null;

  return (
    <SpectreResultsDialogView
      key={session.id}
      session={session}
      onClose={spectreActions.closeSession}
      onCommit={handleCommit}
    />
  );
}
