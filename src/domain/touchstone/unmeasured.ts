// ============================================================================
// Mergen Scope — Unmeasured S-Parameter Metadata Helpers
// ============================================================================
// Pure, React-free helpers for parsing and querying "Not measured" metadata.
// ============================================================================

import type { FileMetadata } from '../../types/file';

const UNMEASURED_TOKEN_RE = /S\s*(?:(\d+)\s*,\s*(\d+)|(\d)\s*(\d))/gi;

export function unmeasuredCellLabel(row0: number, col0: number, portCount?: number): string {
  const row1 = row0 + 1;
  const col1 = col0 + 1;
  const useComma = (portCount !== undefined && portCount >= 10) || row1 >= 10 || col1 >= 10;
  return `S${row1}${useComma ? ',' : ''}${col1}`;
}

export function parseUnmeasuredCells(meta: FileMetadata | undefined): ReadonlySet<string> {
  if (!meta) {
    return new Set();
  }
  const raw = meta['Not measured'] ?? meta['not measured'];
  if (typeof raw !== 'string' || !raw.trim()) {
    return new Set();
  }

  const cells = new Set<string>();
  UNMEASURED_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = UNMEASURED_TOKEN_RE.exec(raw)) !== null) {
    const rowStr = match[1] ?? match[3];
    const colStr = match[2] ?? match[4];
    if (!rowStr || !colStr) continue;
    const row1 = Number.parseInt(rowStr, 10);
    const col1 = Number.parseInt(colStr, 10);
    if (Number.isInteger(row1) && row1 >= 1 && Number.isInteger(col1) && col1 >= 1) {
      cells.add(unmeasuredCellLabel(row1 - 1, col1 - 1));
    }
  }
  return cells;
}

/**
 * The S-parameters (from 0) to plot when a network opens, in plot order: S21 and S11, without those
 * nobody measured. Larger networks start with the matrix only.
 */
export function defaultNetworkCells(portCount: number, meta: FileMetadata | undefined): readonly { readonly row: number; readonly col: number }[] {
  if (portCount < 1 || portCount > 2) return [];
  const unmeasured = parseUnmeasuredCells(meta);
  const measured = ({ row, col }: { row: number; col: number }) => !unmeasured.has(unmeasuredCellLabel(row, col));
  const usual = portCount === 1 ? [{ row: 0, col: 0 }] : [{ row: 1, col: 0 }, { row: 0, col: 0 }];
  const found = usual.filter(measured);
  return found.length ? found : [{ row: 0, col: 1 }, { row: 1, col: 1 }].filter((cell) => cell.row < portCount && measured(cell));
}

/**
 * Whether a view of a network rests on measured data only. The app stores zeros for missing S-parameters,
 * and every other family (Y, Z, ABCD, mixed-mode) needs all of them.
 */
export function isViewMeasured(meta: FileMetadata | undefined, family: string, row0: number, col0: number): boolean {
  const unmeasured = parseUnmeasuredCells(meta);
  return unmeasured.size === 0 || (family === 'S' && !unmeasured.has(unmeasuredCellLabel(row0, col0)));
}

export function hasUnmeasuredCells(meta: FileMetadata | undefined): boolean {
  return parseUnmeasuredCells(meta).size > 0;
}

export function isCellUnmeasured(meta: FileMetadata | undefined, row0: number, col0: number): boolean {
  return parseUnmeasuredCells(meta).has(unmeasuredCellLabel(row0, col0));
}
