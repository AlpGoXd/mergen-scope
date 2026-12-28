import { generateKeyPairSync, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isReviewedPlugin, reviewedPluginSources } from '../../src/domain/plugin-signature';

const body = 'definePlugin({ id: "a" });\n';
const keyPair = () => generateKeyPairSync('ed25519');
const rawKey = (key: KeyObject) => key.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
const signature = (key: KeyObject, text: string) => sign(null, Buffer.from(text), key).toString('base64');

function signedPlugin(root: KeyObject, serial: number, signer = keyPair(), source = body) {
  const key = rawKey(signer.publicKey);
  const cert = signature(root, 'mergen-plugin-certificate-v1\n' + serial + '\n' + key + '\n');
  const payload = source + '// mergen-certificate: ' + serial + ' ' + key + ' ' + cert + '\n';
  return payload + '// mergen-signature: ' + signature(signer.privateKey, 'mergen-plugin-v2\n' + payload) + '\n';
}

function storedSerials() {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  return values;
}

afterEach(() => vi.unstubAllGlobals());

describe('plugin review signature', () => {
  it('accepts a certified plugin offline, including Windows line endings and a BOM', async () => {
    storedSerials();
    const root = keyPair();
    const signed = signedPlugin(root.privateKey, 1);
    const keys = ['nonsense', rawKey(root.publicKey)];
    await expect(isReviewedPlugin(signed, keys)).resolves.toBe(true);
    await expect(isReviewedPlugin('\uFEFF' + signed.replace(/\n/g, '\r\n'), keys)).resolves.toBe(true);
    await expect(isReviewedPlugin(signed)).resolves.toBe(false);
  });

  it('accepts rotation and remembers the high-water serial across page loads', async () => {
    const values = storedSerials();
    const root = keyPair();
    const keys = [rawKey(root.publicKey)];
    const old = signedPlugin(root.privateKey, 1);
    const next = signedPlugin(root.privateKey, 2);
    await expect(isReviewedPlugin(old, keys)).resolves.toBe(true);
    await expect(isReviewedPlugin(next, keys)).resolves.toBe(true);
    expect([...values.values()]).toEqual(['2']);
    vi.resetModules();
    const freshPage = await import('../../src/domain/plugin-signature');
    await expect(freshPage.isReviewedPlugin(old, keys)).resolves.toBe(false);
    await expect(freshPage.isReviewedPlugin(next, keys)).resolves.toBe(true);
  });

  it('returns the latest certificate per root in a batch', async () => {
    storedSerials();
    const root = keyPair();
    const other = keyPair();
    const keys = [rawKey(root.publicKey), rawKey(other.publicKey)];
    const old = signedPlugin(root.privateKey, 1);
    const next = signedPlugin(root.privateKey, 2);
    const independent = signedPlugin(other.privateKey, 1);
    await expect(reviewedPluginSources([old, independent, next], keys)).resolves.toEqual(new Set([independent, next]));
  });

  it('rejects forged and out-of-range certificates without raising the serial', async () => {
    const values = storedSerials();
    const root = keyPair();
    const keys = [rawKey(root.publicKey)];
    const forged = signedPlugin(keyPair().privateKey, 99);
    const overflow = signedPlugin(root.privateKey, 0x80000000);
    await expect(isReviewedPlugin(forged, keys)).resolves.toBe(false);
    await expect(isReviewedPlugin(overflow, keys)).resolves.toBe(false);
    expect(values.size).toBe(0);
    await expect(isReviewedPlugin(signedPlugin(root.privateKey, 1), keys)).resolves.toBe(true);
  });

  it('rejects tampering and authenticates the certificate separately', async () => {
    const values = storedSerials();
    const root = keyPair();
    const keys = [rawKey(root.publicKey)];
    const signer = keyPair();
    const old = signedPlugin(root.privateKey, 1, signer);
    const next = signedPlugin(root.privateKey, 2, signer);
    const newFooter = next.split('\n')[1];
    await expect(isReviewedPlugin(old.replace(/^\/\/ mergen-certificate:.*$/m, newFooter ?? ''), keys)).resolves.toBe(false);
    expect([...values.values()]).toEqual(['2']);
    await expect(isReviewedPlugin(old, keys)).resolves.toBe(false);
    await expect(isReviewedPlugin(next.replace('"a"', '"b"'), keys)).resolves.toBe(false);
    await expect(isReviewedPlugin(next + 'alert(1);\n', keys)).resolves.toBe(false);
    await expect(isReviewedPlugin(body, keys)).resolves.toBe(false);
  });

  it('keeps the downgrade floor in memory when storage is blocked', async () => {
    const blocked = () => { throw new Error('Storage blocked'); };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
    const root = keyPair();
    const keys = [rawKey(root.publicKey)];
    await expect(isReviewedPlugin(signedPlugin(root.privateKey, 2), keys)).resolves.toBe(true);
    await expect(isReviewedPlugin(signedPlugin(root.privateKey, 1), keys)).resolves.toBe(false);
  });
});
