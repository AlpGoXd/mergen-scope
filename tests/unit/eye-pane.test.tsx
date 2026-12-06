// @vitest-environment jsdom
import { useEffect } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChartPane } from '../../src/components/chart/ChartPane';
import { useKeyboard } from '../../src/hooks/use-keyboard';
import { StoreRoot } from '../../src/stores/StoreRoot';
import { useAggregateWorkspace } from '../../src/stores/aggregate-workspace-store';
import { eyeSignal } from './eye-signal';
import { makeTestTrace } from './helpers';

const signal = eyeSignal({ symbols: 256, samplesPerUI: 16, jitterUI: 0.03, noiseV: 0.025 });
const trace = makeTestTrace({
  id: 'scope', name: 'CH1', domain: 'time', family: 'waveform', units: { x: 's', y: 'V' },
  data: Array.from(signal.time, (freq, index) => ({ freq, amp: signal.value[index] ?? NaN })),
});

function EyeWorkspace({ mask }: { mask: string }) {
  const { dispatch } = useAggregateWorkspace();
  useKeyboard();
  useEffect(() => {
    dispatch({ slice: 'files', action: { type: 'ADD_PARSED_FILE', payload: {
      id: 'scope-file', fileName: 'scope.csv', text: '', parsed: { format: 'tabular', meta: {}, traces: [trace] },
    } } });
    dispatch({ slice: 'analysis', action: { type: 'ADD_ANALYSIS', payload: {
      toolId: 'eye-diagram', source: { traceId: trace.id }, params: { mask },
    } } });
  }, [dispatch, mask]);
  return <ChartPane paneId="pane-2" />;
}

function mountEye(mask = 'none') {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(600);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(270);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  Object.defineProperty(SVGElement.prototype, 'getBBox', { configurable: true, value: () => new DOMRect(0, -10, 54, 13) });
  render(<StoreRoot><EyeWorkspace mask={mask} /></StoreRoot>);
  const eye = screen.getByTestId('eye-pane');
  expect(eye).toHaveAttribute('data-eye-ready', 'true');
  return eye;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(SVGElement.prototype, 'getBBox');
});

it('draws solid mask regions and toggles them from the pane settings', () => {
  const plot = within(mountEye('stm-16'));
  const overlay = plot.getByTestId('eye-mask');
  const polygons = overlay.querySelectorAll('polygon');
  expect(polygons.length).toBeGreaterThanOrEqual(2);
  expect(polygons[0]?.parentElement).toHaveAttribute('stroke', 'var(--text)');
  expect(polygons[0]?.parentElement).not.toHaveAttribute('stroke-dasharray');
  expect(overlay).toHaveTextContent(/STM-16 \/ OC-48 · .*hits?/);
  const header = within(screen.getByTestId('chart-pane-header-pane-2'));
  expect(header.queryByRole('button', { name: 'Mask', exact: true })).toBeNull();
  fireEvent.click(header.getByRole('button', { name: 'Pane settings', exact: true }));
  const settings = within(screen.getByLabelText('Pane 2 settings', { selector: '.ui-popover' }));
  const toggle = settings.getByRole('button', { name: 'Show mask', exact: true });
  expect(toggle).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-pressed', 'false');
  expect(plot.queryByTestId('eye-mask')).toBeNull();
});

it('keeps the header toggles and settings synchronized with one overlay state', () => {
  const plot = within(mountEye());
  const header = within(screen.getByTestId('chart-pane-header-pane-2'));
  const opening = header.getByRole('button', { name: 'Opening' });
  const crossings = header.getByRole('button', { name: 'Crossings' });
  expect(header.getByText('rare often')).toBeVisible();
  expect(plot.queryByText('rare often')).toBeNull();
  expect(plot.queryByRole('button', { name: 'Opening' })).toBeNull();
  const [halo, bars] = plot.getByTestId('eye-opening').querySelectorAll('path');
  expect(halo).toHaveAttribute('stroke', 'var(--plot)');
  expect(halo).toHaveAttribute('stroke-width', '4.5');
  expect(halo).toHaveAttribute('stroke-linecap', 'round');
  expect(bars).toHaveAttribute('stroke', 'var(--text)');
  expect(plot.getAllByTestId('eye-crossing')[0]).toHaveAttribute('stroke', bars?.getAttribute('stroke'));
  expect(bars).toHaveAttribute('stroke-width', '1.5');
  expect(halo).toHaveAttribute('d', bars?.getAttribute('d'));
  fireEvent.click(opening);
  expect(opening).toHaveAttribute('aria-pressed', 'false');
  expect(plot.queryAllByTestId('eye-opening')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Pane settings', exact: true }));
  const settings = within(screen.getByLabelText('Pane 2 settings', { selector: '.ui-popover' }));
  expect(settings.getByRole('button', { name: 'Opening' })).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(settings.getByRole('button', { name: 'Opening' }));
  expect(opening).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(settings.getByRole('button', { name: 'Crossings' }));
  expect(crossings).toHaveAttribute('aria-pressed', 'false');
  expect(plot.queryAllByTestId('eye-crossing')).toHaveLength(0);
});

it('changes the visible Y range with plain scroll and fits it with Space', () => {
  const eye = mountEye();
  const fittedY = eye.getAttribute('data-eye-y-range');
  fireEvent.wheel(eye, { clientX: 150, clientY: 80, deltaY: -120 });
  expect(eye).not.toHaveAttribute('data-eye-y-range', fittedY);
  expect(eye).toHaveAttribute('data-eye-x-range', '-0.5,1.5');
  fireEvent.keyDown(document.body, { key: ' ', code: 'Space' });
  expect(eye).toHaveAttribute('data-eye-y-range', fittedY);
});

it('undoes a shading selection from pane settings in one step', () => {
  const eye = mountEye();
  fireEvent.click(screen.getByRole('button', { name: 'Pane settings', exact: true }));
  const trigger = screen.getByRole('button', { name: 'Shading: Trace hue', exact: true });
  expect(trigger).toHaveTextContent(/^$/);
  expect(trigger).toHaveAttribute('title', 'Trace hue');
  expect(trigger.querySelector('.ramp-swatch > span')).toHaveAttribute('style', expect.stringContaining('linear-gradient'));
  fireEvent.click(trigger);
  const shading = within(screen.getByRole('menu', { name: 'Shading' }));
  const inferno = shading.getByRole('menuitemcheckbox', { name: 'Inferno', exact: true });
  expect(within(inferno).getByText('Inferno')).toBeVisible();
  expect(within(inferno).getByText('High contrast for rare paths.')).toBeVisible();
  expect(inferno.querySelector('.ramp-swatch')).toHaveClass('eye-dark-plot');
  expect(inferno).toHaveAttribute('title', 'Inferno');
  fireEvent.click(inferno);
  expect(eye).toHaveAttribute('data-eye-shading', 'inferno');
  expect(trigger).toHaveAccessibleName('Shading: Inferno');
  expect(trigger).toHaveFocus();
  fireEvent.keyDown(document.body, { key: 'Escape' });
  fireEvent.keyDown(document.body, { key: 'z', code: 'KeyZ', ctrlKey: true });
  expect(eye).toHaveAttribute('data-eye-shading', 'trace-hue');
});
