// Pure drop/menu/picker target rules for Results panes (SPEC 4.1, 4.2, 4.3). React-free.
import type { Pane } from '../types/pane';
import type { PaneGrid } from '../types/pane-grid';
import type { AnalysisToolKind } from '../types/registry-contract';
import { appendPaneSlot } from './pane-grid';
import type { MaxGrid } from './pane-grid';

export interface ResultsTargetCard {
  readonly id: string;
  readonly title: string;
  readonly kind: AnalysisToolKind;
}

export interface ResultsTargetPaneInput {
  readonly pane: Pick<Pane, 'id' | 'title' | 'renderMode' | 'typed' | 'resultsSource'>;
  readonly paneLabel: string;
  readonly hasTraces: boolean;
  readonly card: ResultsTargetCard;
  readonly currentCardTitle?: string | null;
}

export type ResultsPaneTargetOutcome =
  | {
      readonly accepted: true;
      readonly kind: 'empty' | 'replace';
      readonly menuLabel: string;
      readonly dropLabel: string;
    }
  | {
      readonly accepted: false;
      readonly kind: 'same-card' | 'incompatible' | 'not-measure';
      readonly menuLabel: string;
      readonly menuReason: string;
      readonly dropReason: string;
    };

export type NewResultsPaneOutcome =
  | {
      readonly allowed: true;
      readonly menuLabel: string;
      readonly dropLabel: string;
    }
  | {
      readonly allowed: false;
      readonly menuLabel: string;
      readonly reason: string;
    };

/** Shared rule for 4.1 (card menu) and 4.2 (drag overlay): which pane accepts which card, with exact reason text. */
export function resultsPaneTargetOutcome(input: ResultsTargetPaneInput): ResultsPaneTargetOutcome {
  const { pane, paneLabel, hasTraces, card, currentCardTitle } = input;
  if (card.kind !== 'measure') {
    const reason = 'Only Measure cards can be shown in a pane';
    return {
      accepted: false,
      kind: 'not-measure',
      menuLabel: paneLabel,
      menuReason: reason,
      dropReason: reason,
    };
  }

  if (pane.renderMode === 'eye') {
    const reason = 'Eye panes belong to Eye diagram cards.';
    return {
      accepted: false,
      kind: 'incompatible',
      menuLabel: paneLabel,
      menuReason: reason,
      dropReason: reason,
    };
  }

  const isEmpty = !pane.typed && !hasTraces;
  if (isEmpty) {
    return {
      accepted: true,
      kind: 'empty',
      menuLabel: `${paneLabel} · empty`,
      dropLabel: `Show ${card.title} here`,
    };
  }

  if (pane.renderMode === 'results') {
    if (pane.resultsSource === card.id) {
      return {
        accepted: false,
        kind: 'same-card',
        menuLabel: `${paneLabel} · shows this card`,
        menuReason: 'Already shown in this pane',
        dropReason: `${paneLabel} already shows ${card.title}`,
      };
    }
    const existing = currentCardTitle || 'Removed card';
    return {
      accepted: true,
      kind: 'replace',
      menuLabel: `${paneLabel} · replaces ${existing}`,
      dropLabel: `Replace ${existing} with ${card.title}`,
    };
  }

  switch (pane.renderMode) {
    case 'table':
      return {
        accepted: false,
        kind: 'incompatible',
        menuLabel: paneLabel,
        menuReason: 'Table · lists trace values',
        dropReason: 'Table panes list trace values · drop on an empty pane',
      };
    case 'smith':
    case 'smith-inverted':
      return {
        accepted: false,
        kind: 'incompatible',
        menuLabel: paneLabel,
        menuReason: 'Smith · takes traces',
        dropReason: 'Smith panes take traces · drop on an empty or Results pane',
      };
    case 'polar':
      return {
        accepted: false,
        kind: 'incompatible',
        menuLabel: paneLabel,
        menuReason: 'Polar · takes traces',
        dropReason: 'Polar panes take traces · drop on an empty or Results pane',
      };
    case 'cartesian':
    default:
      return {
        accepted: false,
        kind: 'incompatible',
        menuLabel: paneLabel,
        menuReason: 'Chart · takes traces',
        dropReason: 'Charts take traces · drop on an empty or Results pane',
      };
  }
}

/** Shared rule for "New pane at the bottom" in 4.1 (menu) and 4.2 (drag strip). */
export function newResultsPaneOutcome(grid: PaneGrid, maxGrid: MaxGrid): NewResultsPaneOutcome {
  const canGrow = appendPaneSlot(grid, maxGrid).added.length > 0;
  if (canGrow) {
    return {
      allowed: true,
      menuLabel: 'New pane at the bottom',
      dropLabel: '+ New pane at the bottom · drop here',
    };
  }
  return {
    allowed: false,
    menuLabel: 'New pane at the bottom',
    reason: `The grid is at its limit (${maxGrid} × ${maxGrid})`,
  };
}

/** Shared availability rule for the empty-pane picker Results tile (SPEC 4.3). */
export function resultsPickerAvailability(measureCount: number): { readonly available: true } | { readonly available: false; readonly reason: string } {
  return measureCount > 0
    ? { available: true }
    : { available: false, reason: 'Add a Measure analysis first' };
}
