import { useState } from 'react';
import type { ReactElement } from 'react';
import type { MixedModeConfig, MixedModePair, MixedModePort } from '../../types/touchstone';
import { PopoverAt } from '../shared/Controls';
import { CloseIcon } from '../shared/Icons';
import {
  defaultMixedModeConfig,
  detectMixedModePreset,
  formatMixedModeOrderMetadata,
  formatMixedModePairsSummary,
  validateMixedModeConfig,
} from '../../domain/touchstone/mixed-mode';

export interface MixedModePairsControlProps {
  portCount: number;
  nativeOrder?: readonly MixedModePort[];
  config: MixedModeConfig | null;
  onChange: (config: MixedModeConfig) => void;
}

export function MixedModePairsControl({
  portCount,
  nativeOrder,
  config,
  onChange,
}: MixedModePairsControlProps): ReactElement | null {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [draftPairs, setDraftPairs] = useState<MixedModePair[]>([]);

  if (nativeOrder && nativeOrder.length > 0) {
    const summary = formatMixedModeOrderMetadata(nativeOrder);
    return (
      <div className="lp-matrix__line">
        <span className="lp-matrix__label">Pairs</span>
        <span className="lp-mm-summary" title={`Touchstone [Mixed-Mode Order]: ${summary}`}>
          {summary}
        </span>
      </div>
    );
  }

  const activeConfig = config ?? defaultMixedModeConfig(portCount, 'adjacent');
  const openEditor = (target: HTMLElement) => {
    if (anchor) {
      setAnchor(null);
      return;
    }
    setDraftPairs(activeConfig.pairs.map((p) => ({ pos: p.pos, neg: p.neg })));
    setAnchor(target);
  };

  const usedInDraft = new Set<number>();
  for (const pair of draftPairs) {
    usedInDraft.add(pair.pos);
    usedInDraft.add(pair.neg);
  }
  const unpairedInDraft = Array.from({ length: portCount }, (_, i) => i + 1).filter(
    (p) => !usedInDraft.has(p),
  );

  const draftConfig: MixedModeConfig = {
    preset: detectMixedModePreset(draftPairs, unpairedInDraft, portCount),
    pairs: draftPairs,
    singleEnded: unpairedInDraft,
  };
  const draftValid = validateMixedModeConfig(draftConfig, portCount);

  const updatePort = (pairIdx: number, side: 'pos' | 'neg', nextPort: number) => {
    setDraftPairs((prev) =>
      prev.map((pair, idx) => {
        if (idx === pairIdx) {
          return side === 'pos' ? { pos: nextPort, neg: pair.neg } : { pos: pair.pos, neg: nextPort };
        }
        return pair;
      }),
    );
  };

  const addPair = () => {
    if (unpairedInDraft.length < 2) return;
    const [p, n] = unpairedInDraft;
    if (p === undefined || n === undefined) return;
    setDraftPairs((prev) => [...prev, { pos: p, neg: n }]);
  };

  const removePair = (pairIdx: number) => {
    if (draftPairs.length <= 1) return;
    setDraftPairs((prev) => prev.filter((_, idx) => idx !== pairIdx));
  };

  const adjacentLabel = portCount === 4 ? '(1,2)(3,4)' : 'Adjacent';
  const throughLabel = portCount === 4 ? '(1,3)(2,4)' : 'Through';
  const summary = formatMixedModePairsSummary(activeConfig);

  return (
    <div className="lp-matrix__line">
      <span className="lp-matrix__label">Pairs</span>
      {portCount >= 4 ? (
        <span className="lp-seg" role="group" aria-label="Differential port pairing">
          <button
            type="button"
            className="lp-seg__item"
            aria-pressed={activeConfig.preset === 'adjacent'}
            title={`Adjacent pairs: ${formatMixedModePairsSummary(defaultMixedModeConfig(portCount, 'adjacent'))}`}
            onClick={() => onChange(defaultMixedModeConfig(portCount, 'adjacent'))}
          >
            {adjacentLabel}
          </button>
          <button
            type="button"
            className="lp-seg__item"
            aria-pressed={activeConfig.preset === 'through'}
            title={`Through pairs: ${formatMixedModePairsSummary(defaultMixedModeConfig(portCount, 'through'))}`}
            onClick={() => onChange(defaultMixedModeConfig(portCount, 'through'))}
          >
            {throughLabel}
          </button>
        </span>
      ) : (
        <span className="lp-mm-summary" title={summary}>
          {summary}
        </span>
      )}
      <button
        type="button"
        className="lp-toggle"
        aria-pressed={activeConfig.preset === 'custom'}
        aria-expanded={anchor !== null}
        title={`Edit differential port pairs (current: ${summary})`}
        onClick={(e) => openEditor(e.currentTarget)}
      >
        Edit…
      </button>
      {anchor && (
        <PopoverAt label="Edit differential port pairs" at={anchor} onClose={() => setAnchor(null)}>
          <div className="lp-mm-editor" role="dialog" aria-label="Edit differential port pairs">
            <div className="lp-mm-editor__title">Differential port pairs (+ / −)</div>
            {draftPairs.map((pair, idx) => (
              <div key={idx} className="lp-mm-editor__row">
                <span className="lp-mm-editor__tag">D{idx + 1}</span>
                <select
                  aria-label={`D${idx + 1} positive port`}
                  className="lp-mm-editor__select"
                  value={pair.pos}
                  onChange={(e) => updatePort(idx, 'pos', Number(e.target.value))}
                >
                  {Array.from({ length: portCount }, (_, i) => i + 1).map((p) => (
                    <option key={p} value={p}>
                      +{p}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={`D${idx + 1} negative port`}
                  className="lp-mm-editor__select"
                  value={pair.neg}
                  onChange={(e) => updatePort(idx, 'neg', Number(e.target.value))}
                >
                  {Array.from({ length: portCount }, (_, i) => i + 1).map((p) => (
                    <option key={p} value={p}>
                      −{p}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="lp-icon-btn"
                  disabled={draftPairs.length <= 1}
                  aria-label={`Remove pair D${idx + 1}`}
                  title={draftPairs.length <= 1 ? 'At least one pair is required' : `Remove D${idx + 1}`}
                  onClick={() => removePair(idx)}
                >
                  <CloseIcon />
                </button>
              </div>
            ))}
            <div className="lp-mm-editor__se">
              {unpairedInDraft.length
                ? `Single-ended: ${unpairedInDraft.map((p) => `S${p}`).join(', ')}`
                : 'All ports paired'}
            </div>
            {!draftValid && (
              <div style={{ color: 'var(--danger-ink)' }}>
                Each port must be used at most once.
              </div>
            )}
            <div className="lp-mm-editor__foot">
              {unpairedInDraft.length >= 2 && (
                <button type="button" className="lp-toggle" onClick={addPair}>
                  + Pair
                </button>
              )}
              <span style={{ flex: 1 }} />
              <button
                type="button"
                className="lp-toggle"
                disabled={!draftValid}
                onClick={() => {
                  if (!draftValid) return;
                  onChange(draftConfig);
                  setAnchor(null);
                }}
              >
                Apply
              </button>
            </div>
          </div>
        </PopoverAt>
      )}
    </div>
  );
}
