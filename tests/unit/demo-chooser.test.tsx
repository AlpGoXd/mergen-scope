// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DemoChooser } from '../../src/components/demo/DemoChooser';
import { DEMO_RECIPES } from '../../src/demo/recipes';

afterEach(cleanup);

describe('DemoChooser (SPEC 5, 7)', () => {
  it('renders a card per recipe with thumbnail cells matching the recipe grid', () => {
    render(
      <DemoChooser
        recipes={DEMO_RECIPES}
        busyId={null}
        error={null}
        onSelect={vi.fn()}
        onOpenFiles={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByTestId('demo-chooser')).toBeTruthy();
    for (const recipe of DEMO_RECIPES) {
      const card = screen.getByTestId(`demo-card-${recipe.id}`);
      expect(card.textContent).toContain(recipe.title);
      expect(card.textContent).toContain(`${recipe.grid.cols} × ${recipe.grid.rows}`);
      expect(card.textContent).toContain(recipe.description);

      const cells = card.querySelectorAll('.demo-chooser__thumb-cell');
      expect(cells.length).toBe(recipe.panes.length);
      recipe.panes.forEach((pane, idx) => {
        expect(cells[idx]?.getAttribute('data-pane-mode')).toBe(pane.mode);
      });
    }
    const eyeCell = screen.getByTestId('demo-card-eye').querySelector<HTMLElement>('[data-pane-mode="eye"]');
    expect(eyeCell?.textContent).toBe('Eye');
    expect(eyeCell?.style.gridColumn).toBe('1 / 3');
    expect(eyeCell?.style.gridRow).toBe('2 / 3');
  });

  it('moves focus with arrow keys and closes on Escape or close button', () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const onOpenFiles = vi.fn();

    render(
      <DemoChooser
        recipes={DEMO_RECIPES}
        busyId={null}
        error={null}
        onSelect={onSelect}
        onOpenFiles={onOpenFiles}
        onClose={onClose}
      />,
    );

    const firstCard = screen.getByTestId('demo-card-vna');
    const secondCard = screen.getByTestId('demo-card-s-matrix');
    firstCard.focus();
    expect(document.activeElement).toBe(firstCard);

    fireEvent.keyDown(firstCard, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(secondCard);

    fireEvent.keyDown(secondCard, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(firstCard);

    fireEvent.click(firstCard);
    expect(onSelect).toHaveBeenCalledWith('vna');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('demo-chooser-close'));
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: /Or start from your own data/i }));
    expect(onOpenFiles).toHaveBeenCalledTimes(1);
  });

  it('shows busy state and inline error on the affected card', () => {
    const { rerender } = render(
      <DemoChooser
        recipes={DEMO_RECIPES}
        busyId="scope"
        error={null}
        onSelect={vi.fn()}
        onOpenFiles={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const scopeCard = screen.getByTestId('demo-card-scope');
    expect(scopeCard.getAttribute('aria-busy')).toBe('true');
    expect((scopeCard as HTMLButtonElement).disabled).toBe(true);

    rerender(
      <DemoChooser
        recipes={DEMO_RECIPES}
        busyId={null}
        error={{ id: 'spectrum', message: 'HTTP 404' }}
        onSelect={vi.fn()}
        onOpenFiles={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const spectrumCard = screen.getByTestId('demo-card-spectrum');
    expect(spectrumCard.textContent).toContain('The demo could not be loaded.');
    expect(spectrumCard.textContent).toContain('HTTP 404');
  });
});
