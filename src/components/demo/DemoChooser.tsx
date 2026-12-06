import { useEffect, useRef, type KeyboardEvent, type ReactElement } from 'react';
import { equal, paneRects } from '../../domain/pane-grid';
import type { PaneRenderMode } from '../../types/pane';
import type { DemoId, DemoRecipe } from '../../demo/recipes';
import './demo-chooser.css';

export interface DemoLoadError {
  readonly id: DemoId;
  readonly message: string;
}

export interface DemoChooserProps {
  readonly recipes: readonly DemoRecipe[];
  readonly busyId: DemoId | null;
  readonly error: DemoLoadError | null;
  readonly onSelect: (id: DemoId) => void;
  readonly onOpenFiles: () => void;
  readonly onClose: () => void;
}

function paneModeWord(mode: PaneRenderMode): string {
  switch (mode) {
    case 'cartesian': return 'Chart';
    case 'smith': return 'Smith';
    case 'polar': return 'Polar';
    case 'table': return 'Table';
    case 'results': return 'Results';
    case 'eye': return 'Eye';
    default: return 'Chart';
  }
}

function RecipeThumbnail({ recipe }: { readonly recipe: DemoRecipe }): ReactElement {
  const { cols, rows, merges = [], colWeights, rowWeights } = recipe.grid;
  const cw = colWeights ?? equal(cols);
  const rw = rowWeights ?? equal(rows);
  const rects = paneRects({ cols, rows, merges, colWeights: cw, rowWeights: rw });
  const dense = cols * rows > 9;

  return (
    <div
      className={`demo-chooser__thumb${dense ? ' demo-chooser__thumb--dense' : ''}`}
      aria-hidden="true"
      style={{
        gridTemplateColumns: cw.map((w) => `${w}fr`).join(' '),
        gridTemplateRows: rw.map((w) => `${w}fr`).join(' '),
      }}
    >
      {rects.map((rect, idx) => {
        const pane = recipe.panes[idx];
        const word = pane ? paneModeWord(pane.mode) : 'Chart';
        return (
          <span
            key={`${rect.c0}-${rect.r0}-${rect.c1}-${rect.r1}`}
            className="demo-chooser__thumb-cell"
            data-pane-mode={pane?.mode ?? 'cartesian'}
            style={{
              gridColumn: `${rect.c0 + 1} / ${rect.c1 + 2}`,
              gridRow: `${rect.r0 + 1} / ${rect.r1 + 2}`,
            }}
          >
            {word}
          </span>
        );
      })}
    </div>
  );
}

export function DemoChooser({
  recipes,
  busyId,
  error,
  onSelect,
  onOpenFiles,
  onClose,
}: DemoChooserProps): ReactElement {
  const gridRef = useRef<HTMLDivElement>(null);

  // Focus moves into the chooser when it opens, so keyboard users land on the first demo.
  useEffect(() => {
    gridRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, []);

  // Esc closes the chooser before the app's own shortcuts see it (capture phase): while the chooser is open,
  // Escape means "close the chooser", not "disarm a tool".
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const handleGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const key = event.key;
    if (key !== 'ArrowRight' && key !== 'ArrowLeft' && key !== 'ArrowDown' && key !== 'ArrowUp') {
      return;
    }
    const grid = gridRef.current;
    if (!grid) return;
    const buttons = Array.from(grid.querySelectorAll<HTMLButtonElement>('button.demo-chooser__card'));
    const currentIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (currentIndex < 0 || buttons.length === 0) return;

    event.preventDefault();
    const cols = (() => {
      const firstTop = buttons[0]?.getBoundingClientRect().top ?? 0;
      const inFirstRow = buttons.filter((btn) => Math.abs(btn.getBoundingClientRect().top - firstTop) < 4).length;
      return Math.max(1, inFirstRow);
    })();

    let nextIndex = currentIndex;
    if (key === 'ArrowRight') nextIndex = (currentIndex + 1) % buttons.length;
    else if (key === 'ArrowLeft') nextIndex = (currentIndex - 1 + buttons.length) % buttons.length;
    else if (key === 'ArrowDown') nextIndex = Math.min(buttons.length - 1, currentIndex + cols);
    else if (key === 'ArrowUp') nextIndex = Math.max(0, currentIndex - cols);

    buttons[nextIndex]?.focus();
  };

  return (
    <section
      className="demo-chooser"
      data-testid="demo-chooser"
      aria-label="Try a demo"
    >
      <div className="demo-chooser__inner">
        <header className="demo-chooser__header">
          <div>
            <h2 className="demo-chooser__title">Try a demo</h2>
            <p className="demo-chooser__subtitle">
              Each one opens a real workspace with sample data. Pick the instrument you use; you can open your own file at any time.
            </p>
          </div>
          <button
            type="button"
            className="demo-chooser__close"
            data-testid="demo-chooser-close"
            aria-label="Close demo chooser"
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div
          ref={gridRef}
          className="demo-chooser__grid"
          onKeyDown={handleGridKeyDown}
        >
          {recipes.map((recipe) => {
            const isBusy = busyId === recipe.id;
            const cardError = error?.id === recipe.id ? error.message : null;
            return (
              <button
                key={recipe.id}
                type="button"
                className="demo-chooser__card"
                data-testid={`demo-card-${recipe.id}`}
                aria-busy={isBusy || undefined}
                disabled={busyId !== null}
                onClick={() => onSelect(recipe.id)}
              >
                <RecipeThumbnail recipe={recipe} />
                <div className="demo-chooser__card-head">
                  <span className="demo-chooser__card-title">{recipe.title}</span>
                  <span className="demo-chooser__card-grid">
                    {recipe.grid.cols} × {recipe.grid.rows}
                  </span>
                </div>
                <p className="demo-chooser__card-desc">{recipe.description}</p>
                <div className="demo-chooser__tags">
                  {recipe.tags.map((tag) => (
                    <span key={tag} className="demo-chooser__tag">{tag}</span>
                  ))}
                </div>
                {isBusy && (
                  <span className="demo-chooser__status" role="status">
                    Loading demo…
                  </span>
                )}
                {cardError && (
                  <div className="demo-chooser__error" role="alert">
                    The demo could not be loaded. {cardError}
                  </div>
                )}
              </button>
            );
          })}

          <button
            type="button"
            className="demo-chooser__card demo-chooser__card--own"
            disabled={busyId !== null}
            onClick={onOpenFiles}
          >
            <span className="demo-chooser__own-label">Or start from your own data</span>
            <span className="demo-chooser__own-cta">Open…</span>
          </button>
        </div>
      </div>
    </section>
  );
}
