import { MAX_INSTALLED_SOURCE_BYTES, pluginSourceError } from '../plugins/plugin-source';
import { PLUGIN_REVIEW_ROOT_KEYS } from './plugin-review-keys';

// Keep the wire format and signed messages in sync with mergen-plugins/scripts/signature.mjs.
const FOOTER = /\n(\/\/ mergen-certificate: ([1-9][0-9]{0,9}) ([A-Za-z0-9+/]{43}=) ([A-Za-z0-9+/]{86}==))\n\/\/ mergen-signature: ([A-Za-z0-9+/]{86}==)$/;
const CERTIFICATE_CONTEXT = 'mergen-plugin-certificate-v1\n';
const PLUGIN_CONTEXT = 'mergen-plugin-v2\n';
const MAX_SERIAL = 0x7fffffff;
const SERIAL_PREFIX = 'mergen-plugin-root-serial:';
const serials = new Map<string, number>();
const serialChanges = new EventTarget();
const encoder = new TextEncoder();

interface Certificate {
  readonly root: string;
  readonly serial: number;
}

function decode(base64: string, bytes: number): Uint8Array<ArrayBuffer> {
  if (base64.length !== Math.ceil(bytes / 3) * 4) throw new Error('Invalid Ed25519 field length');
  const binary = atob(base64);
  if (binary.length !== bytes || btoa(binary) !== base64) throw new Error('Invalid Ed25519 field encoding');
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function highestSerial(root: string): number {
  const seen = serials.get(root) ?? 0;
  try {
    const stored = localStorage.getItem(SERIAL_PREFIX + root);
    if (stored && /^[1-9][0-9]{0,9}$/.test(stored) && Number(stored) <= MAX_SERIAL) {
      const highest = Math.max(seen, Number(stored));
      serials.set(root, highest);
      return highest;
    }
  } catch {
    // Storage can be unavailable for a local copy of the app.
  }
  return seen;
}

async function rememberSerial(root: string, serial: number): Promise<void> {
  const update = () => {
    if (serial <= highestSerial(root)) return;
    serials.set(root, serial);
    try {
      localStorage.setItem(SERIAL_PREFIX + root, String(serial));
    } catch {
      // Keep the highest verified serial in memory for this page.
    }
    serialChanges.dispatchEvent(new Event('change'));
  };
  try {
    const locks = globalThis.navigator?.locks;
    if (locks) {
      await locks.request(SERIAL_PREFIX + root, update);
      return;
    }
  } catch {
    // Some local contexts deny access to Web Locks.
  }
  update();
}

export function onPluginReviewSerialChange(listener: () => void): () => void {
  const storageChanged = (event: StorageEvent) => {
    if (event.key?.startsWith(SERIAL_PREFIX)) listener();
  };
  serialChanges.addEventListener('change', listener);
  window.addEventListener('storage', storageChanged);
  return () => {
    serialChanges.removeEventListener('change', listener);
    window.removeEventListener('storage', storageChanged);
  };
}

async function verify(key: string, signature: string, message: Uint8Array<ArrayBuffer>): Promise<boolean> {
  try {
    const publicKey = await crypto.subtle.importKey('raw', decode(key, 32), 'Ed25519', false, ['verify']);
    return await crypto.subtle.verify('Ed25519', publicKey, decode(signature, 64), message);
  } catch {
    // An invalid field or a browser without Ed25519 leaves the plugin unmarked.
    return false;
  }
}

async function verifyPlugin(source: string, roots: readonly string[]): Promise<Certificate | undefined> {
  if (!roots.length || pluginSourceError(source, MAX_INSTALLED_SOURCE_BYTES)) return;
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trimEnd();
  // The entire footer is under 300 characters. Leave room for the newline before it.
  const tailStart = Math.max(0, text.length - 300);
  const footer = FOOTER.exec(text.slice(tailStart));
  if (!footer) return;
  const [, certificateLine, serialText, signingKey, rootSignature, pluginSignature] = footer;
  if (!certificateLine || !serialText || !signingKey || !rootSignature || !pluginSignature) return;
  const serial = Number(serialText);
  if (serial > MAX_SERIAL) return;
  try {
    decode(signingKey, 32);
  } catch {
    return;
  }

  const certificateMessage = encoder.encode(CERTIFICATE_CONTEXT + serialText + '\n' + signingKey + '\n');
  for (const root of roots) {
    if (!await verify(root, rootSignature, certificateMessage)) continue;
    await rememberSerial(root, serial);
    if (serial < highestSerial(root)) return;
    const body = text.slice(0, tailStart + footer.index + 1);
    const pluginMessage = encoder.encode(PLUGIN_CONTEXT + body + certificateLine + '\n');
    if (await verify(signingKey, pluginSignature, pluginMessage)) return { root, serial };
    return;
  }
}

/** Compare against the final serials after verifying the whole batch of installed plugins. */
export async function reviewedPluginSources(
  sources: readonly string[],
  roots: readonly string[] = PLUGIN_REVIEW_ROOT_KEYS,
): Promise<ReadonlySet<string>> {
  const certificates = await Promise.all(sources.map(source => verifyPlugin(source, roots)));
  return new Set(sources.filter((_, index) => {
    const certificate = certificates[index];
    return certificate && certificate.serial >= highestSerial(certificate.root);
  }));
}

export async function isReviewedPlugin(source: string, roots: readonly string[] = PLUGIN_REVIEW_ROOT_KEYS): Promise<boolean> {
  return (await reviewedPluginSources([source], roots)).has(source);
}
