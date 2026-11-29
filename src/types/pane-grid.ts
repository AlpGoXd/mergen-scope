export interface GridRect {
  readonly c0: number;
  readonly r0: number;
  readonly c1: number;
  readonly r1: number;
}

export interface PaneGrid {
  readonly cols: number;
  readonly rows: number;
  readonly merges: readonly GridRect[];
  readonly colWeights: readonly number[];
  readonly rowWeights: readonly number[];
}
