// ============================================================================
// Mergen Scope — Text decoding for measurement files
// ============================================================================
// Instruments and Excel write UTF-8, UTF-16 ("Unicode text") and Windows-1252 ("ANSI").
// Reading ANSI as UTF-8 turns "µs" into "�s", so the encoding is checked, not assumed.
// ============================================================================

const isControl = (byte: number) => byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d;

/** Bytes looked at for control characters; the same span the binary check reads. */
const CONTROL_SNIFF_BYTES = 8_192;

function utf16Encoding(bytes: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return null;
}

/**
 * The text of a measurement file, or null when the bytes are not text. Handles UTF-8, UTF-16 with a byte order
 * mark and Windows-1252, and drops the Ctrl-Z or NUL padding some instruments put after the last line.
 */
export function decodeMeasurementText(bytes: Uint8Array): string | null {
  const utf16 = utf16Encoding(bytes);
  if (utf16) {
    const text = new TextDecoder(utf16).decode(bytes).replace(/[\0\x1a]+$/, '');
    // Raw 16-bit samples can start with the same two bytes; those do not decode to mostly Latin text.
    const head = Array.from(text.slice(0, 1_024));
    const latin = head.filter((char) => char < '\u0250' && !isControl(char.charCodeAt(0))).length;
    return text.includes('\0') || latin < head.length * 0.9 ? null : text;
  }
  let end = bytes.length;
  while (end > 0 && (bytes[end - 1] === 0 || bytes[end - 1] === 0x1a)) end -= 1;
  if (end === 0 && bytes.length > 0) return null;
  const body = bytes.subarray(0, end);
  if (body.subarray(0, CONTROL_SNIFF_BYTES).some(isControl) || body.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    return new TextDecoder('windows-1252').decode(body);
  }
}
