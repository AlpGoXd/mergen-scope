// @vitest-environment jsdom
import { act, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TraceNameCell, TraceRow, TraceSecondaryOutputLink } from '../../src/components/left-panel/Rows';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('measures the available name slot after shortening and only remeasures when it changes', () => {
  const measureText = vi.fn((value: string) => ({ width: Array.from(value).length * 6 }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue({ measureText } as unknown as CanvasRenderingContext2D);

  const observers = new Map<Element, (width: number) => void>();
  vi.stubGlobal('ResizeObserver', class {
    private target?: Element;

    constructor(private readonly callback: (entries: Pick<ResizeObserverEntry, 'contentRect'>[]) => void) {}

    observe(target: Element) {
      this.target = target;
      observers.set(target, width => {
        const contentRect = new DOMRect(0, 0, width, 16);
        this.callback([{ contentRect }]);
      });
    }

    disconnect() {
      if (this.target) observers.delete(this.target);
    }
  });

  const name = 'eye-prbs7-nrz-with-a-long-file-name.csv';
  const rowProps = {
    name, hue: 270, interp: 'Auto', panes: [1], visible: true,
    onVisible: vi.fn(), onSelect: vi.fn(), onInterp: vi.fn(), onPanes: vi.fn(), onRename: vi.fn(), onRemove: vi.fn(),
  } as const;
  const labels = [
    <TraceRow {...rowProps} />,
    <TraceRow {...rowProps} child created />,
    <TraceRow {...rowProps} selected />,
    <TraceRow {...rowProps} child created selected />,
    <TraceRow {...rowProps} selected outputs={{ count: 2, folded: false, onToggle: vi.fn() }} />,
    <TraceNameCell name={name} />,
  ];

  for (const row of labels) {
    const { container, unmount } = render(row);
    const label = container.querySelector('.lp-trace__title .lp-name');
    const resize = label && observers.get(label);
    if (!resize) throw new Error('Expected the observer to watch the outer name slot');

    expect(label).toHaveTextContent(name);
    act(() => resize(92));
    expect(label).toHaveTextContent(/^eye-prbs…me\.csv$/);
    expect(label?.closest('[title]')?.getAttribute('title')).toContain(name);
    const callsAfterShortening = measureText.mock.calls.length;

    act(() => resize(92));
    expect(label).toHaveTextContent(/^eye-prbs…me\.csv$/);
    expect(measureText).toHaveBeenCalledTimes(callsAfterShortening);

    act(() => resize(name.length * 6));
    expect(label).toHaveTextContent(name);
    unmount();
  }

  const title = `Select ƒ ${name} (under CH1)`;
  const { getByRole } = render(<TraceSecondaryOutputLink outputName={name} count={1} title={title} onSelect={vi.fn()} />);
  const link = getByRole('button', { name: `↳ ƒ ${name}` });
  const label = link.querySelector('.lp-trace__secondary-name');
  const resize = label && observers.get(label);
  if (!resize) throw new Error('Expected the observer to watch the output name slot');
  act(() => resize(92));
  expect(label).toHaveTextContent(/^eye-prbs…me\.csv$/);
  expect(link).toHaveAttribute('title', title);
  expect(link).toHaveAccessibleName(`↳ ƒ ${name}`);
});
