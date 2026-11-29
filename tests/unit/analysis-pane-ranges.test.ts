// @vitest-environment jsdom
import React from 'react';
import { act, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { paneRangesOf } from '../../src/domain/analysis/instances';
import { useAnalysisContext } from '../../src/hooks/use-analysis-context';
import { StoreRoot } from '../../src/stores/StoreRoot';
import {
  initialWorkspaceState,
  useAggregateWorkspace,
  workspaceReducer,
} from '../../src/stores/aggregate-workspace-store';
import type { TouchstoneNetwork } from '../../src/types/touchstone';
import type { Trace } from '../../src/types/trace';
import { makeTestTrace } from './helpers';

describe('paneRangesOf stability', () => {
  it('supports 1-arg calls and omits panes with null x views', () => {
    const result = paneRangesOf({
      'pane-1': { x: [10, 50] },
      'pane-2': { x: null },
      'pane-3': { x: [100, 200] },
    });
    expect(result).toEqual({
      'pane-1': { left: 10, right: 50 },
      'pane-3': { left: 100, right: 200 },
    });
  });

  it('returns the exact prev object when Y changes or null-x panes change', () => {
    const prev = paneRangesOf({
      'pane-1': { x: [0, 10] },
      'pane-2': { x: [20, 40] },
    });
    const afterYOnly = paneRangesOf(
      {
        'pane-1': { x: [0, 10] },
        'pane-2': { x: [20, 40] },
        'pane-3': { x: null },
      },
      prev,
    );
    expect(afterYOnly).toBe(prev);
  });

  it('preserves unchanged pane range references when another pane X range changes', () => {
    const prev = paneRangesOf({
      'pane-1': { x: [0, 10] },
      'pane-2': { x: [20, 40] },
    });
    const next = paneRangesOf(
      {
        'pane-1': { x: [0, 10] },
        'pane-2': { x: [25, 35] },
      },
      prev,
    );
    expect(next).not.toBe(prev);
    expect(next['pane-1']).toBe(prev['pane-1']);
    expect(next['pane-2']).not.toBe(prev['pane-2']);
    expect(next['pane-2']).toEqual({ left: 25, right: 35 });
  });

  it('returns a new map when a non-null pane is removed', () => {
    const prev = paneRangesOf({
      'pane-1': { x: [0, 10] },
      'pane-2': { x: [20, 40] },
    });
    const next = paneRangesOf({ 'pane-1': { x: [0, 10] } }, prev);
    expect(next).not.toBe(prev);
    expect(next['pane-1']).toBe(prev['pane-1']);
    expect(next['pane-2']).toBeUndefined();
  });
});

describe('useAnalysisContext X-only and Touchstone stability', () => {
  it('preserves paneRanges, visibleRange, inputs, and touchstone across Y-only and X-zoom updates', () => {
    const network: TouchstoneNetwork = {
      parameterType: 'S',
      portCount: 2,
      referenceOhms: 50,
      freqUnit: 'Hz',
      dataFormat: 'RI',
      comments: [],
      samples: [
        { freq: 1e9, sMatrix: [[{ re: 0.1, im: 0 }, { re: 0.01, im: 0 }], [{ re: 0.8, im: 0 }, { re: 0.1, im: 0 }]] },
        { freq: 2e9, sMatrix: [[{ re: 0.2, im: 0 }, { re: 0.02, im: 0 }], [{ re: 0.7, im: 0 }, { re: 0.2, im: 0 }]] },
      ],
      matrixFormat: 'full',
      version: 1,
    };
    const trace = {
      ...makeTestTrace({
        id: 's21',
        name: 's21',
        data: [
          { freq: 1e9, amp: -1.9 },
          { freq: 2e9, amp: -3.1 },
        ],
      }),
      fileId: 'ts-file',
      fileName: 'amp.s2p',
      touchstoneNetwork: network,
    } as Trace;

    let workspace!: ReturnType<typeof useAggregateWorkspace>;
    const contexts: ReturnType<typeof useAnalysisContext>[] = [];

    function Probe() {
      workspace = useAggregateWorkspace();
      const ctx = useAnalysisContext();
      contexts.push(ctx);
      return React.createElement('div', { 'data-testid': 'probe' });
    }

    render(React.createElement(StoreRoot, null, React.createElement(Probe)));

    let state = workspaceReducer(initialWorkspaceState(), {
      slice: 'files',
      action: {
        type: 'ADD_PARSED_FILE',
        payload: {
          id: 'ts-file',
          fileName: 'amp.s2p',
          text: '',
          parsed: { format: 'touchstone', meta: {}, traces: [trace], touchstoneNetwork: network },
        },
      },
    });
    state = workspaceReducer(state, {
      slice: 'panes',
      limit: 4,
      action: { type: 'ASSIGN_TRACE_TO_PANE', payload: { trace, targetPaneId: 'pane-1', allTraces: [trace] } },
    });
    state = workspaceReducer(state, {
      slice: 'panes',
      limit: 4,
      action: { type: 'CREATE_PANE', limit: 4 },
    });
    const secondPaneId = state.panes.panes[1]?.id ?? 'pane-2';
    state = workspaceReducer(state, {
      slice: 'lines',
      action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [1e9, 2e9], y: [-10, 0] } } },
    });
    state = workspaceReducer(state, {
      slice: 'lines',
      action: { type: 'SET_PANE_VIEW', payload: { paneId: secondPaneId, view: { x: [1e9, 2e9], y: [-10, 0] } } },
    });

    act(() => {
      workspace.historyDispatch({ type: 'change', command: { slice: 'restore', state } });
    });

    const baseline = contexts[contexts.length - 1];
    expect(baseline).toBeDefined();
    expect(baseline?.inputs.touchstone).not.toBeNull();
    expect(baseline?.inputs.visibleRange).toEqual({ left: 1e9, right: 2e9 });

    // 1. Y-only view change + Y-zoom should preserve paneRanges, visibleRange, and inputs object identity.
    act(() => {
      workspace.dispatch({
        slice: 'lines',
        action: { type: 'SET_PANE_VIEW', payload: { paneId: 'pane-1', view: { x: [1e9, 2e9], y: [-20, 5] } } },
      });
      workspace.dispatch({
        slice: 'panes',
        limit: 4,
        action: { type: 'SET_PANE_Y_ZOOM', payload: { paneId: 'pane-1', zoom: { min: -20, max: 5 } } },
      });
    });

    const afterY = contexts[contexts.length - 1];
    expect(afterY?.inputs.paneRanges).toBe(baseline?.inputs.paneRanges);
    expect(afterY?.inputs.visibleRange).toBe(baseline?.inputs.visibleRange);
    expect(afterY?.inputs).toBe(baseline?.inputs);

    // 2. X zoom + X view change on pane-2 should preserve pane-1 range and touchstone identity.
    act(() => {
      workspace.dispatch({
        slice: 'panes',
        limit: 4,
        action: { type: 'SET_PANE_ZOOM', payload: { paneId: 'pane-1', zoom: { left: 1.1e9, right: 1.9e9 } } },
      });
      workspace.dispatch({
        slice: 'lines',
        action: { type: 'SET_PANE_VIEW', payload: { paneId: secondPaneId, view: { x: [1.2e9, 1.8e9], y: [-10, 0] } } },
      });
    });

    const afterX = contexts[contexts.length - 1];
    expect(afterX?.inputs.paneRanges?.['pane-1']).toBe(baseline?.inputs.paneRanges?.['pane-1']);
    expect(afterX?.inputs.visibleRange).toBe(baseline?.inputs.visibleRange);
    expect(afterX?.inputs.touchstone).toBe(baseline?.inputs.touchstone);
  });
});
