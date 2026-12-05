import { describe, expect, it } from 'vitest';
import { removalUndoSteps } from '../../src/domain/results-pane-undo';
import type { ResultsUndoSnapshot, ResultsUndoStep } from '../../src/domain/results-pane-undo';

const panes = [{ id: 'pane-1' }, { id: 'pane-2' }];
const traces = {};
const markers: unknown[] = [];
const lines: unknown[] = [];
const layout = {};
const withCard = [{ id: 'a1' }, { id: 'a2' }];
const withoutCard = [{ id: 'a1' }];

function snap(analyses: readonly { id: string }[], activePaneId: string | null, paneList: unknown = panes): ResultsUndoSnapshot {
  return { panes: { panes: paneList, activePaneId }, analysis: { analyses }, traces, markers, lines, layout };
}
const removal: ResultsUndoStep = { before: snap(withCard, 'pane-1'), after: snap(withoutCard, 'pane-1') };
const activate: ResultsUndoStep = { before: snap(withoutCard, 'pane-1'), after: snap(withoutCard, 'pane-2') };

describe('removalUndoSteps', () => {
  it('is one step when the removal is the latest step', () => {
    expect(removalUndoSteps([removal], 'a2')).toBe(1);
  });

  it('counts back over steps that only changed the active pane', () => {
    expect(removalUndoSteps([removal, activate], 'a2')).toBe(2);
    expect(removalUndoSteps([removal, activate, activate], 'a2')).toBe(3);
  });

  it('is 0 when a real change came after the removal', () => {
    const edit: ResultsUndoStep = { before: snap(withoutCard, 'pane-1'), after: snap(withoutCard, 'pane-1', [{ id: 'pane-1' }]) };
    expect(removalUndoSteps([removal, edit], 'a2')).toBe(0);
  });

  it('is 0 for another card or an empty history', () => {
    expect(removalUndoSteps([removal], 'a1')).toBe(0);
    expect(removalUndoSteps([], 'a2')).toBe(0);
  });
});
