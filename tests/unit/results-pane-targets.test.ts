import { describe, expect, it } from 'vitest';
import {
  newResultsPaneOutcome,
  resultsPaneTargetOutcome,
  resultsPickerAvailability,
} from '../../src/domain/results-pane-targets';
import { resizeGrid } from '../../src/domain/pane-grid';

const measureCard = { id: 'a-1', title: 'Peak Table', kind: 'measure' as const };
const mathCard = { id: 'a-2', title: 'FFT', kind: 'math' as const };

describe('results-pane-targets', () => {
  it('accepts empty panes and other-card Results panes with SPEC labels', () => {
    expect(resultsPaneTargetOutcome({
      pane: { id: 'pane-3', title: 'Pane 3', renderMode: 'cartesian', typed: false },
      paneLabel: 'Pane 3',
      hasTraces: false,
      card: measureCard,
    })).toEqual({
      accepted: true,
      kind: 'empty',
      menuLabel: 'Pane 3 · empty',
      dropLabel: 'Show Peak Table here',
    });

    expect(resultsPaneTargetOutcome({
      pane: { id: 'pane-4', title: 'Pane 4', renderMode: 'results', typed: true, resultsSource: 'a-other' },
      paneLabel: 'Pane 4',
      hasTraces: false,
      card: measureCard,
      currentCardTitle: 'IP3 · two-tone',
    })).toEqual({
      accepted: true,
      kind: 'replace',
      menuLabel: 'Pane 4 · replaces IP3 · two-tone',
      dropLabel: 'Replace IP3 · two-tone with Peak Table',
    });
  });

  it('refuses same-card Results panes, non-Results panes, and Math cards with exact reasons', () => {
    expect(resultsPaneTargetOutcome({
      pane: { id: 'pane-5', title: 'Pane 5', renderMode: 'results', typed: true, resultsSource: measureCard.id },
      paneLabel: 'Pane 5',
      hasTraces: false,
      card: measureCard,
    })).toMatchObject({
      accepted: false,
      kind: 'same-card',
      menuLabel: 'Pane 5 · shows this card',
    });

    expect(resultsPaneTargetOutcome({
      pane: { id: 'pane-1', title: 'Pane 1', renderMode: 'cartesian', typed: true },
      paneLabel: 'Pane 1',
      hasTraces: true,
      card: measureCard,
    })).toMatchObject({
      accepted: false,
      kind: 'incompatible',
      menuReason: 'Chart · takes traces',
      dropReason: 'Charts take traces · drop on an empty or Results pane',
    });

    expect(resultsPaneTargetOutcome({
      pane: { id: 'pane-2', title: 'Pane 2', renderMode: 'table', typed: true },
      paneLabel: 'Pane 2',
      hasTraces: false,
      card: measureCard,
    })).toMatchObject({
      accepted: false,
      kind: 'incompatible',
      menuReason: 'Table · lists trace values',
      dropReason: 'Table panes list trace values · drop on an empty pane',
    });

    expect(resultsPaneTargetOutcome({
      pane: { id: 'pane-6', title: 'Pane 6', renderMode: 'smith', typed: true },
      paneLabel: 'Pane 6',
      hasTraces: false,
      card: measureCard,
    })).toMatchObject({ accepted: false, menuReason: 'Smith · takes traces' });

    expect(resultsPaneTargetOutcome({
      pane: { id: 'pane-7', title: 'Pane 7', renderMode: 'polar', typed: true },
      paneLabel: 'Pane 7',
      hasTraces: false,
      card: measureCard,
    })).toMatchObject({ accepted: false, menuReason: 'Polar · takes traces' });

    expect(resultsPaneTargetOutcome({
      pane: { id: 'pane-3', title: 'Pane 3', renderMode: 'cartesian', typed: false },
      paneLabel: 'Pane 3',
      hasTraces: false,
      card: mathCard,
    })).toMatchObject({ accepted: false, kind: 'not-measure' });
  });

  it('checks grid limit for New pane at the bottom and picker availability', () => {
    const one = { cols: 1, rows: 1, colWeights: [1], rowWeights: [1], merges: [] };
    expect(newResultsPaneOutcome(one, 4)).toEqual({
      allowed: true,
      menuLabel: 'New pane at the bottom',
      dropLabel: '+ New pane at the bottom · drop here',
    });
    const full = resizeGrid(one, 4, 4).grid;
    expect(newResultsPaneOutcome(full, 4)).toEqual({
      allowed: false,
      menuLabel: 'New pane at the bottom',
      reason: 'The grid is at its limit (4 × 4)',
    });
    expect(resultsPickerAvailability(0)).toEqual({ available: false, reason: 'Add a Measure analysis first' });
    expect(resultsPickerAvailability(2)).toEqual({ available: true });
  });
});
