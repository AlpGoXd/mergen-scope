import { describe, expect, it } from 'vitest';
import { validateFormSchema, validatePluginManifest } from '../../src/domain/plugin-manifest';

const device = { id: 'bench-1', name: 'Bench', transport: { kind: 'websocket', defaultPort: 8765 } };
const manifest = {
  id: 'bridge', apiVersion: 1, name: 'Bridge', version: '1.0.0', author: 'Author',
  description: 'Reads the bench instrument', contributes: { devices: [device] },
};

describe('external plugin manifest', () => {
  it('returns a data-only copy of the supported declaration', () => {
    const input = {
      ...manifest, extra: 'drop',
      contributes: { devices: [{ ...device, extra: true, transport: { ...device.transport, host: 'elsewhere' } }] },
    };
    const result = validatePluginManifest(input);
    expect(result).toEqual({ ok: true, manifest });
    if (result.ok) {
      expect(result.manifest).not.toBe(input);
      expect(result.manifest.contributes.devices?.[0]?.transport).not.toBe(input.contributes.devices[0]?.transport);
    }
  });

  it.each([
    { apiVersion: 2 }, { apiVersion: '1' }, { id: '' }, { id: 'a'.repeat(65) }, { id: 'a/b' },
    { id: 'Upper' }, { version: '0.1.1-beta' }, { name: 'n'.repeat(61) }, { name: ' ' },
    { author: '' }, { author: 'a'.repeat(81) }, { description: '' }, { description: 'd'.repeat(201) },
  ])('rejects invalid top-level metadata %j', (changes) => {
    expect(validatePluginManifest({ ...manifest, ...changes }).ok).toBe(false);
  });

  it('names an unsupported contribution and reports the API version error', () => {
    expect(validatePluginManifest({ ...manifest, apiVersion: 2 })).toEqual({
      ok: false, reason: 'This plugin needs a newer Mergen Scope.',
    });
    expect(validatePluginManifest({ ...manifest, contributes: { ...manifest.contributes, commands: [] } }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('commands') });
  });

  it.each([
    [], [device, device], Array.from({ length: 9 }, (_, id) => ({ ...device, id: String(id) })),
    [{ ...device, id: '_bench' }], [{ ...device, name: '' }], [{ ...device, note: 'x'.repeat(81) }],
    [{ ...device, readTimeoutMs: 999 }], [{ ...device, readTimeoutMs: 600001 }], [{ ...device, readTimeoutMs: Infinity }],
    [{ ...device, transport: { kind: 'websocket', defaultPort: 1023 } }],
    [{ ...device, transport: { kind: 'websocket', defaultPort: 65536 } }],
    [{ ...device, transport: { kind: 'websocket', defaultPort: 1024.5 } }],
    [{ ...device, transport: { kind: 'unknown' } }],
  ].map((devices) => [devices]))('rejects an invalid device list %#', (devices) => {
    expect(validatePluginManifest({ ...manifest, contributes: { devices } }).ok).toBe(false);
  });

  it('accepts declared limits', () => {
    const devices = Array.from({ length: 8 }, (_, index) => ({
      ...device, id: `d${index}`, readTimeoutMs: index === 0 ? 1000 : 600000,
      transport: { kind: 'websocket', defaultPort: index === 0 ? 1024 : 65535 },
      note: 'n'.repeat(80),
    }));
    expect(validatePluginManifest({ ...manifest, contributes: { devices } }).ok).toBe(true);
  });

  it('checks the speed and USB IDs of a serial device', () => {
    const check = (transport: object) => validatePluginManifest({ ...manifest, contributes: { devices: [{ ...device, transport: { kind: 'serial', ...transport } }] } });
    for (const transport of [{ baudRate: 300 }, { baudRate: 12_000_000, match: [{ usbVendorId: 0x303a }, { usbVendorId: 0, usbProductId: 0xffff }] }]) {
      const checked = check({ ...transport, extra: 1 });
      expect(checked.ok && checked.manifest.contributes.devices?.[0]?.transport).toEqual({ kind: 'serial', ...transport });
    }
    for (const baudRate of [undefined, '115200', 299, 12_000_001, 9600.5]) {
      expect(check({ baudRate })).toEqual({ ok: false, reason: 'Device "bench-1": Serial baudRate must be an integer from 300 to 12000000.' });
    }
    for (const match of [[], {}, 'all', [{}], [{ usbVendorId: 65536 }], [{ usbVendorId: 1, usbProductId: -1 }], [null], Array(17).fill({ usbVendorId: 1 })]) {
      expect(check({ baudRate: 9600, match }), JSON.stringify(match)).toMatchObject({ ok: false, reason: expect.stringMatching(/Serial match/) });
    }
  });

  it('names the plugin device and panel field in validation errors', () => {
    const withPanel = (panel: unknown) => validatePluginManifest({ ...manifest, contributes: { devices: [{ ...device, panel }] } });
    expect(withPanel({ start: { kind: 'frequency', title: 'Start', defaultValue: 5, min: 10 } })).toEqual({
      ok: false, reason: 'Device "bench-1": Invalid device panel field "start": defaultValue must lie between min and max.',
    });
    expect(withPanel({ name: { kind: 'text', title: 'Name' } })).toEqual({
      ok: false,
      reason: 'Device "bench-1": Invalid device panel field "name": defaultValue must be text within maxLength.',
    });
    expect(validatePluginManifest({ ...manifest, contributes: { devices: [device, { ...device, id: 'two', name: '' }] } }))
      .toEqual({ ok: false, reason: 'Device "two": Device name must contain 1 to 60 characters.' });
    expect(validatePluginManifest({ ...manifest, contributes: { devices: [device, device] } }))
      .toEqual({ ok: false, reason: 'Plugin device ID "bench-1" is used twice.' });
    expect(validatePluginManifest({ ...manifest, contributes: { devices: [{ ...device, id: 'Bad' }] } }))
      .toEqual({ ok: false, reason: 'Plugin device 1 needs an ID of lower-case letters, digits and hyphens.' });
  });
});

describe('external plugin form schema', () => {
  const field = { kind: 'number', title: 'Count', defaultValue: 1 };
  it('checks every field kind and strips unknown properties', () => {
    const panel = {
      _Count: { ...field, min: 0, max: 2, step: 1, integer: true, unit: 'x' },
      Frequency: { kind: 'frequency', title: 'Start', defaultValue: 1e6, min: 0, max: 1e9 },
      points: { kind: 'choice', title: 'Points', options: ['100', '200'], defaultValue: '100' },
      active: { kind: 'boolean', title: 'Active', defaultValue: false },
      model: { kind: 'readout', title: 'Model', help: 'Model name' },
      reset: { kind: 'action', title: 'Reset', danger: true },
    };
    expect(validateFormSchema({ ...panel, reset: { ...panel.reset, extra: true } }))
      .toEqual({ ok: true, schema: panel });
    expect(validateFormSchema(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}`, field]))).ok)
      .toBe(true);
  });

  it.each(['__proto__', 'constructor', 'prototype', '_form', '', 'a/b', 'a'.repeat(65)])(
    'refuses the field id %s',
    (id) => expect(validateFormSchema({ [id]: field }).ok).toBe(false),
  );

  it.each([
    { title: '' }, { title: 'a'.repeat(61) }, { help: true }, { unit: 123 }, { min: NaN }, { min: 2 },
    { max: 0 }, { max: '2' }, { step: 0 }, { step: Infinity }, { integer: 'yes' },
    { integer: true, defaultValue: 1.5 }, { kind: 'frequency', defaultValue: -1 },
    { kind: 'choice', defaultValue: 'a', options: [] },
    { kind: 'choice', defaultValue: 'a', options: ['a', 'a'] },
    { kind: 'choice', defaultValue: 'a', options: ['b'] },
    { kind: 'choice', defaultValue: '0', options: Array.from({ length: 101 }, (_, i) => String(i)) },
    { kind: 'choice', defaultValue: 'a', options: ['a', 2] },
    { kind: 'boolean', defaultValue: 'true' }, { kind: 'readout', unit: [] },
    { kind: 'action', danger: 'yes' }, { kind: 'unknown' },
  ])('rejects an invalid field descriptor %#', (changes) => {
    expect(validateFormSchema({ value: { ...field, ...changes } }).ok).toBe(false);
  });

  it('rejects oversized panels and accepts 100 distinct options', () => {
    expect(validateFormSchema(Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`f${i}`, field]))).ok)
      .toBe(false);
    expect(validateFormSchema({
      value: { kind: 'choice', title: 'Value', defaultValue: '0', options: Array.from({ length: 100 }, (_, i) => String(i)) },
    }).ok).toBe(true);
  });
});
