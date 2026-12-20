export const MAX_INSTALLED_SOURCE_BYTES = 1024 * 1024;
export const MAX_BUNDLED_SOURCE_BYTES = 20 * 1024 * 1024;

export function pluginSourceSize(source: string): number {
  return new TextEncoder().encode(source).byteLength;
}

export function pluginSourceError(source: string, maxBytes: number): string | undefined {
  if (source.length > maxBytes || pluginSourceSize(source) > maxBytes) {
    return `Plugin file must be at most ${maxBytes / (1024 * 1024)} MiB.`;
  }
}
