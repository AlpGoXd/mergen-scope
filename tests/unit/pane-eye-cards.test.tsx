// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { usePaneEyeCards } from '../../src/hooks/use-pane-eye-cards';
import { AnalysisStoreProvider, useAnalysisDispatch, useAnalysisState } from '../../src/stores/analysis-store';
import { makeTestTrace } from './helpers';

const sourceTraces = [makeTestTrace({ id: 'source', domain: 'time', units: { x: 's', y: 'V' } })];

it('keeps the same pane Eye cards across unrelated analysis updates', () => {
  const { result } = renderHook(() => ({
    cards: usePaneEyeCards(sourceTraces),
    dispatch: useAnalysisDispatch(),
    state: useAnalysisState(),
  }), { wrapper: AnalysisStoreProvider });

  act(() => {
    const { dispatch } = result.current;
    dispatch({ type: 'ADD_ANALYSIS', payload: { toolId: 'eye-diagram', source: { traceId: 'source' } } });
    dispatch({ type: 'ADD_ANALYSIS', payload: { toolId: 'eye-diagram', source: { traceId: 'other' } } });
    dispatch({ type: 'ADD_ANALYSIS', payload: { toolId: 'peak-table', source: { traceId: 'other' } } });
  });
  const { cards, state } = result.current;
  expect(cards.map(card => card.id)).toEqual(['analysis-1']);

  const highlightedPeak = { analysisId: 'analysis-3', n: 2 };
  act(() => result.current.dispatch({ type: 'SET_HIGHLIGHTED_PEAK', payload: highlightedPeak }));
  expect(result.current.state).not.toBe(state);
  expect(result.current.state.highlightedPeak).toEqual(highlightedPeak);
  expect(result.current.cards).toBe(cards);

  act(() => {
    const { dispatch } = result.current;
    dispatch({ type: 'SET_ANALYSIS_COLLAPSED', payload: { id: 'analysis-1', collapsed: true } });
    dispatch({ type: 'SET_ANALYSIS_PARAMS', payload: { id: 'analysis-1', params: { shading: 'grey' } } });
    dispatch({ type: 'SET_EYE_CARD_NAME', payload: { id: 'analysis-2', name: 'Other eye' } });
  });
  expect(result.current.cards).toBe(cards);

  act(() => result.current.dispatch({
    type: 'SET_ANALYSIS_PARAMS',
    payload: { id: 'analysis-1', params: { timing: 'manual', bitLengthPs: 120 } },
  }));
  const retimed = result.current.cards;
  expect(retimed).not.toBe(cards);
  expect(retimed[0]?.params).toMatchObject({ timing: 'manual', bitLengthPs: 120 });

  act(() => result.current.dispatch({
    type: 'SET_EYE_CARD_NAME',
    payload: { id: 'analysis-1', name: 'Source eye' },
  }));
  expect(result.current.cards).not.toBe(retimed);
  expect(result.current.cards[0]?.name).toBe('Source eye');
});
