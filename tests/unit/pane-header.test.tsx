// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaneHeader } from '../../src/components/chart/PaneHeader';
import { PaneTypeChip } from '../../src/components/panes/PaneTypeChip';

const source = 'eye-prbs7-nrz-noisy';
const fullEyeLabel = 'Eye · eye-prbs7-nrz-n…';

function renderHeader(width: number, eye: boolean) {
  // JSDOM has no layout. Supply widths for the visible pieces and let the header measure each step.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
  render(
    <PaneHeader name="Pane 2" target={false} eyeSourceName={eye ? source : undefined}
      chip={fit => <PaneTypeChip fit={fit} icon={eye ? 'eye' : 'chart'} label={eye ? 'Eye' : 'Chart'}
        sourceName={eye ? source : undefined} locked={eye} open={false} onClick={() => {}} />}
      count={eye ? '2 050 UI folded' : '1 trace'}
      legend={eye && <span data-testid="legend">rare often</span>}
      overlayToggles={eye && <button>Opening</button>}
      scale="X 0.25 UI/div"
      samples={eye ? null : iconOnly => <button aria-label="Samples">{iconOnly ? '' : 'Samples'}</button>}>
      <button>Pane settings</button>
    </PaneHeader>,
  );
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    const chip = this.querySelector('.ptc');
    const label = chip?.querySelector('.ptc-label');
    const chipWidth = chip?.hasAttribute('data-compact') ? 25 : chip?.querySelector('.ptc-prefix') ? 140
      : label?.textContent?.includes('·') ? 170 : 60;
    const samples = this.querySelector('[aria-label="Samples"]');
    return 75 + chipWidth
      + (this.querySelector('.ph-count') ? 80 : 0)
      + (this.querySelector('[data-testid="legend"]') ? 100 : 0)
      + (this.querySelector('.ph-scale') ? 200 : 0)
      + (this.textContent?.includes('Opening') ? 165 : 0)
      + (samples ? samples.textContent ? 80 : 22 : 0);
  });
});

afterEach(() => vi.restoreAllMocks());

describe('pane header fit', () => {
  it.each([
    [800, fullEyeLabel, true, true, true, true],
    [700, 'Eye', true, true, true, true],
    [600, 'Eye', false, true, true, true],
    [450, 'Eye', false, false, true, true],
    [230, 'Eye', false, false, false, true],
    [150, 'Eye', false, false, false, false],
    [105, '', false, false, false, false],
  ])('fits the Eye header at %i px', (width, label, legend, overlays, scale, count) => {
    renderHeader(width, true);
    const chip = screen.getByRole('button', { name: `Eye · ${source}. Locked chart type` });
    expect(chip.textContent).toBe(label);
    expect(chip).toHaveAttribute('title', `Eye · ${source}`);
    expect(chip.hasAttribute('data-compact')).toBe(!label);
    expect(screen.queryByTestId('legend') !== null).toBe(legend);
    expect(screen.queryByRole('button', { name: 'Opening' }) !== null).toBe(overlays);
    expect(screen.queryByText('X 0.25 UI/div') !== null).toBe(scale);
    expect(screen.queryByText('2 050 UI folded') !== null).toBe(count);
    expect(screen.getByRole('button', { name: 'Pane settings' })).toBeVisible();
  });

  it.each([
    [580, 'Chart typeChart', true, true, 'Samples'],
    [380, 'Chart typeChart', false, true, 'Samples'],
    [300, 'Chart typeChart', false, false, 'Samples'],
    [220, 'Chart', false, false, 'Samples'],
    [185, '', false, false, 'Samples'],
    [130, '', false, false, ''],
  ])('keeps the standard Chart fit at %i px', (width, label, scale, count, samples) => {
    renderHeader(width, false);
    const chip = screen.getByRole('button', { name: 'Chart type: Chart. Change chart type' });
    expect(chip.textContent).toBe(label);
    expect(chip).not.toHaveAttribute('title');
    expect(chip.hasAttribute('data-compact')).toBe(!label);
    expect(screen.queryByText('X 0.25 UI/div') !== null).toBe(scale);
    expect(screen.queryByText('1 trace') !== null).toBe(count);
    expect(screen.getByRole('button', { name: 'Samples' }).textContent).toBe(samples);
    expect(screen.getByRole('button', { name: 'Pane settings' })).toBeVisible();
  });
});
