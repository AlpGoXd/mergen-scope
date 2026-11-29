export function defaultTitle(index: number): string { return `Pane ${index + 1}`; }
export function isDefaultTitle(title: string): boolean { return /^Pane [1-9]\d*$/.test(title); }
export function renumberTitles<T extends { title: string; customTitle?: boolean }>(panes: readonly T[]): T[] {
  return panes.map((pane, index) => !pane.customTitle && isDefaultTitle(pane.title) && pane.title !== defaultTitle(index) ? { ...pane, title: defaultTitle(index) } : pane);
}
