// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { EditLayoutIcon } from '../../src/components/shared/Icons';
import { paneCount } from '../../src/domain/pane-grid';
import type { PaneGrid } from '../../src/types/pane-grid';

const grid = (cols: number, rows: number, merges: PaneGrid['merges'] = []): PaneGrid => ({
  cols, rows, merges,
  colWeights: Array.from({ length: cols }, () => 1 / cols),
  rowWeights: Array.from({ length: rows }, () => 1 / rows),
});

it('draws one outline per pane in a fixed 16 x 12 box, merges included', () => {
  const plain = render(<EditLayoutIcon grid={grid(3, 2)} />);
  const icon = plain.getByTestId('edit-layout-glyph');
  expect(icon).toHaveAttribute('width', '16');
  expect(icon).toHaveAttribute('height', '12');
  expect(icon.querySelectorAll('rect[data-pane-glyph]')).toHaveLength(6);
  plain.unmount();

  const merged = grid(2, 2, [{ c0: 0, r0: 0, c1: 1, r1: 0 }]);
  const view = render(<EditLayoutIcon grid={merged} />);
  const next = view.getByTestId('edit-layout-glyph');
  expect(next.querySelectorAll('rect[data-pane-glyph]')).toHaveLength(paneCount(merged));
  expect(next).toHaveAttribute('width', '16');
  expect(next).toHaveAttribute('height', '12');
});
