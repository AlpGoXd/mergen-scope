/** Apple keyboards: ⌘ instead of Ctrl, and ⌥ for copying a drag. */
export const isApplePlatform = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');

/** The key that copies a dragged trace instead of moving it. */
export const copyKeyLabel = isApplePlatform ? '⌥' : 'Ctrl';
