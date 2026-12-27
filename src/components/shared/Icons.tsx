import { useId } from 'react';
import type { ReactElement } from 'react';
import { paneRects } from '../../domain/pane-grid';
import type { PaneGrid } from '../../types/pane-grid';

export interface IconProps {
  size?: number;
  className?: string;
}

function SvgIcon({ size = 12, className, d }: IconProps & { d: string }): ReactElement {
  return (
    <svg
      className={className ? `ui-icon ${className}` : 'ui-icon'}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={d} />
    </svg>
  );
}

export function CloseIcon(props: IconProps): ReactElement {
  return <SvgIcon {...props} d="M6 6l12 12M18 6L6 18" />;
}

export function WarningIcon(props: IconProps): ReactElement {
  return <SvgIcon {...props} d="M12 4L2.5 20h19L12 4zM12 10v4M12 17h.01" />;
}

export function CaretDownIcon(props: IconProps): ReactElement {
  return <SvgIcon {...props} d="M6 9l6 6 6-6" />;
}

export function CaretUpIcon(props: IconProps): ReactElement {
  return <SvgIcon {...props} d="M6 15l6-6 6 6" />;
}

export function ChevronLeftIcon(props: IconProps): ReactElement {
  return <SvgIcon {...props} d="M15 6l-6 6 6 6" />;
}

export function ChevronRightIcon(props: IconProps): ReactElement {
  return <SvgIcon {...props} d="M9 6l6 6-6 6" />;
}

export function ChevronUpIcon(props: IconProps): ReactElement {
  return <SvgIcon {...props} d="M6 15l6-6 6 6" />;
}

export function CheckIcon(props: IconProps): ReactElement {
  return <SvgIcon {...props} d="M5 12.5l4.5 4.5 9.5-9.5" />;
}

const GLYPH = { x: 0.5, y: 0.5, width: 12.5, height: 9.5 };
const PENCIL = '8.5,11 10.98,10.36 15.42,5.92 13.58,4.08 9.14,8.52';

/**
 * The current grid as a tiny glyph (one outline per pane, merges included) with a pencil over its lower-right corner.
 * A fixed 16 × 12 px box, so the button never changes width whatever the grid is.
 */
export function EditLayoutIcon({ grid, className }: { grid: PaneGrid; className?: string }): ReactElement {
  const mask = useId();
  const cellWidth = GLYPH.width / grid.cols;
  const cellHeight = GLYPH.height / grid.rows;
  const stroke = Math.max(0.4, Math.min(1, Math.min(cellWidth, cellHeight) / 2.5));
  const inset = stroke / 2;
  return (
    <svg
      className={className ? `ui-icon edit-layout-icon ${className}` : 'ui-icon edit-layout-icon'}
      width={16}
      height={12}
      viewBox="0 0 16 12"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      data-testid="edit-layout-glyph"
    >
      <mask id={mask} maskUnits="userSpaceOnUse" x={0} y={0} width={16} height={12}>
        <rect width={16} height={12} fill="white" />
        <polygon points={PENCIL} fill="black" stroke="black" strokeWidth={2.4} />
      </mask>
      <g mask={`url(#${mask})`} strokeWidth={stroke}>
        {paneRects(grid).map(({ c0, r0, c1, r1 }) => (
          <rect
            key={`${c0}-${r0}`}
            x={GLYPH.x + c0 * cellWidth + inset}
            y={GLYPH.y + r0 * cellHeight + inset}
            width={(c1 - c0 + 1) * cellWidth - stroke}
            height={(r1 - r0 + 1) * cellHeight - stroke}
            data-pane-glyph=""
          />
        ))}
      </g>
      <polygon points={PENCIL} strokeWidth={1.1} />
    </svg>
  );
}
