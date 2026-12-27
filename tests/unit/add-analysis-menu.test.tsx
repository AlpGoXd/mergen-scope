// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AnalysisPanelStack } from '../../src/components/analysis/AnalysisPanelStack';
import { AggregateWorkspaceProvider, useAggregateWorkspace } from '../../src/stores/aggregate-workspace-store';
import type { Trace } from '../../src/types/trace';
import { makeTestTrace } from './helpers';

function mountMenu(trace: Trace) {
  let current: ReturnType<typeof useAggregateWorkspace> | undefined;
  function Panel() {
    current = useAggregateWorkspace();
    return <AnalysisPanelStack />;
  }
  render(<AggregateWorkspaceProvider><Panel /></AggregateWorkspaceProvider>);
  act(() => current?.dispatch({ slice: 'files', action: {
    type: 'ADD_PARSED_FILE',
    payload: { id: 'source', fileName: 'scope.csv', text: '', parsed: { format: 'tabular', meta: {}, traces: [trace] } },
  } }));
}

function openMenu() {
  fireEvent.click(screen.getByRole('button', { name: '+ Add analysis', expanded: false }));
  return within(screen.getByRole('dialog', { name: 'Add analysis' }));
}

const headings = () => Array.from(document.querySelectorAll('.an-menu__heading')).map(node => node.textContent);

describe('Add analysis menu groups', () => {
  it('groups tools by task with Signal integrity first for a time trace, and no kind filter chips', () => {
    mountMenu(makeTestTrace({ domain: 'time', units: { x: 's', y: 'V' } }));
    const menu = openMenu();
    expect(headings()[0]).toBe('Signal integrity');
    expect(headings().slice(-2)).toEqual(['Measure', 'Math']);
    expect(menu.queryByRole('button', { name: /^(All|Math|Measure)$/ })).toBeNull();
    expect(menu.getByRole('option', { name: /^Eye diagram/ })).not.toHaveAttribute('aria-disabled');
  });

  it('moves tools that cannot run into a fold that starts closed and lists them greyed with their reason', () => {
    mountMenu(makeTestTrace({ domain: 'frequency', units: { x: 'Hz', y: 'V' } }));
    const menu = openMenu();
    expect(menu.queryByRole('option', { name: /^Eye diagram/ })).toBeNull();
    const fold = menu.getByRole('button', { name: /^Not for this trace \(\d+\)$/ });
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    const eye = menu.getByRole('option', { name: /^Eye diagram/ });
    // The refusal has a way out (Change X unit on the card), so the card can still be added.
    expect(eye).not.toHaveAttribute('aria-disabled');
    expect(eye).toHaveTextContent('This is a frequency trace (X in Hz): Eye diagram reads a time signal. If X is really time, change its X unit.');
  });

  it('searches one flat list that keeps disabled tools and drops the groups and the fold', () => {
    mountMenu(makeTestTrace({ domain: 'frequency', units: { x: 'Hz', y: 'V' } }));
    const menu = openMenu();
    fireEvent.change(menu.getByRole('textbox', { name: 'Search analyses' }), { target: { value: 'eye' } });
    expect(headings()).toEqual(['Matching “eye”']);
    expect(menu.getByRole('option', { name: /^Eye diagram/ })).not.toHaveAttribute('aria-disabled');
    expect(menu.queryByRole('button', { name: /^Not for this trace/ })).toBeNull();
  });

  it('arrow keys walk the enabled tools in the order shown', () => {
    mountMenu(makeTestTrace({ domain: 'time', units: { x: 's', y: 'V' } }));
    const menu = openMenu();
    const search = menu.getByRole('textbox', { name: 'Search analyses' });
    const enabled = menu.getAllByRole('option').filter(option => !option.hasAttribute('aria-disabled'));
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(enabled[0]).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(enabled[1]).toHaveAttribute('aria-selected', 'true');
  });
});
