import { describe, expect, expectTypeOf, it } from 'vitest';
import { defaultFormValues, validateFormValues } from '../../src/domain/plugin-form';
import type {
  DeviceDefinition,
  DeviceSession,
  FormSchema,
  MessageLink,
  SerialLink,
} from '../../src/types/plugin';

const TEST_SCHEMA: FormSchema = {
  averages: {
    kind: 'number',
    title: 'Averages',
    defaultValue: 4,
    min: 1,
    max: 64,
    integer: true,
  },
  powerDbm: {
    kind: 'number',
    title: 'Power',
    defaultValue: -10.5,
    min: -30,
    max: 10,
    unit: 'dBm',
  },
  startFreq: {
    kind: 'frequency',
    title: 'Start frequency',
    defaultValue: 1e6,
    min: 50e3,
    max: 6e9,
  },
  points: {
    kind: 'choice',
    title: 'Points',
    defaultValue: '201',
    options: ['101', '201', '401'],
  },
  calEnabled: {
    kind: 'boolean',
    title: 'Calibration',
    defaultValue: true,
  },
  temperature: {
    kind: 'readout',
    title: 'Temperature',
    unit: 'C',
  },
  calibrate: {
    kind: 'action',
    title: 'Calibrate',
  },
};

function makeDummySession(): DeviceSession {
  return {
    identify: async () => ({ model: 'Dummy' }),
    read: async () => ({
      kind: 'network',
      network: {
        name: 'Dummy',
        ports: 1,
        z0: 50,
        freqHz: [1e6, 2e6],
        s: { S11: { re: [0, 0], im: [0, 0] } },
      },
    }),
    close: async () => undefined,
  };
}

describe('defaultFormValues', () => {
  it('returns defaults for value fields and excludes readout and action fields', () => {
    const defaults = defaultFormValues(TEST_SCHEMA);
    expect(defaults).toEqual({
      averages: 4,
      powerDbm: -10.5,
      startFreq: 1e6,
      points: '201',
      calEnabled: true,
    });
    expect(Object.hasOwn(defaults, 'temperature')).toBe(false);
    expect(Object.hasOwn(defaults, 'calibrate')).toBe(false);
  });
});

describe('validateFormValues', () => {
  it('applies defaults for undefined input, missing keys, and undefined field values', () => {
    const fromUndefined = validateFormValues(TEST_SCHEMA, undefined);
    expect(fromUndefined).toEqual({
      ok: true,
      values: {
        averages: 4,
        powerDbm: -10.5,
        startFreq: 1e6,
        points: '201',
        calEnabled: true,
      },
    });

    const partial = validateFormValues(TEST_SCHEMA, {
      averages: 8,
      powerDbm: undefined,
    });
    expect(partial).toEqual({
      ok: true,
      values: {
        averages: 8,
        powerDbm: -10.5,
        startFreq: 1e6,
        points: '201',
        calEnabled: true,
      },
    });
  });

  it('drops unknown keys and excludes readout/action keys even when supplied', () => {
    const result = validateFormValues(TEST_SCHEMA, {
      averages: 16,
      unknownKey: 'ignore-me',
      temperature: 25,
      calibrate: true,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.values).toEqual({
      averages: 16,
      powerDbm: -10.5,
      startFreq: 1e6,
      points: '201',
      calEnabled: true,
    });
    expect(Object.hasOwn(result.values, 'unknownKey')).toBe(false);
    expect(Object.hasOwn(result.values, 'temperature')).toBe(false);
    expect(Object.hasOwn(result.values, 'calibrate')).toBe(false);
  });

  it('rejects non-object and non-plain built-in values while accepting Object.create(null)', () => {
    for (const bad of [null, [], 'str', 123, false, new Date(), new Map(), /re/]) {
      const res = validateFormValues(TEST_SCHEMA, bad);
      expect(res.ok).toBe(false);
      if (res.ok) continue;
      expect(typeof res.errors._form).toBe('string');
      expect(res.errors._form?.length).toBeGreaterThan(0);
    }

    const nullProtoValues = Object.assign(Object.create(null) as Record<string, unknown>, {
      averages: 12,
    });
    const okRes = validateFormValues(TEST_SCHEMA, nullProtoValues);
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.values['averages']).toBe(12);
    }
  });

  it('enforces min, max, integer, and finite checks on number fields', () => {
    const tooLow = validateFormValues(TEST_SCHEMA, { averages: 0 });
    expect(tooLow.ok).toBe(false);
    if (!tooLow.ok) expect(tooLow.errors.averages).toMatch(/at least 1/i);

    const tooHigh = validateFormValues(TEST_SCHEMA, { averages: 65 });
    expect(tooHigh.ok).toBe(false);
    if (!tooHigh.ok) expect(tooHigh.errors.averages).toMatch(/at most 64/i);

    const nonInt = validateFormValues(TEST_SCHEMA, { averages: 2.5 });
    expect(nonInt.ok).toBe(false);
    if (!nonInt.ok) expect(nonInt.errors.averages).toMatch(/integer/i);

    const nanPower = validateFormValues(TEST_SCHEMA, { powerDbm: Number.NaN });
    expect(nanPower.ok).toBe(false);
    if (!nanPower.ok) expect(nanPower.errors.powerDbm).toMatch(/finite/i);

    const infPower = validateFormValues(TEST_SCHEMA, { powerDbm: Number.POSITIVE_INFINITY });
    expect(infPower.ok).toBe(false);
    if (!infPower.ok) expect(infPower.errors.powerDbm).toMatch(/finite/i);

    const wrongType = validateFormValues(TEST_SCHEMA, { powerDbm: '-10.5' });
    expect(wrongType.ok).toBe(false);
    if (!wrongType.ok) expect(wrongType.errors.powerDbm).toMatch(/finite/i);
  });

  it('enforces min, max, and finite checks on frequency fields', () => {
    const tooLow = validateFormValues(TEST_SCHEMA, { startFreq: 10e3 });
    expect(tooLow.ok).toBe(false);
    if (!tooLow.ok) expect(tooLow.errors.startFreq).toMatch(/at least/i);

    const tooHigh = validateFormValues(TEST_SCHEMA, { startFreq: 7e9 });
    expect(tooHigh.ok).toBe(false);
    if (!tooHigh.ok) expect(tooHigh.errors.startFreq).toMatch(/at most/i);

    const nanFreq = validateFormValues(TEST_SCHEMA, { startFreq: Number.NaN });
    expect(nanFreq.ok).toBe(false);
    if (!nanFreq.ok) expect(nanFreq.errors.startFreq).toMatch(/finite/i);

    const infFreq = validateFormValues(TEST_SCHEMA, { startFreq: Number.NEGATIVE_INFINITY });
    expect(infFreq.ok).toBe(false);
    if (!infFreq.ok) expect(infFreq.errors.startFreq).toMatch(/finite/i);
  });

  it('rejects invalid choice options and non-boolean booleans, collecting errors by field id', () => {
    const bad = validateFormValues(TEST_SCHEMA, {
      points: '999',
      calEnabled: 'true',
      averages: 1.2,
    });
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.errors.points).toMatch(/101, 201, 401/);
    expect(bad.errors.calEnabled).toMatch(/true or false/i);
    expect(bad.errors.averages).toMatch(/integer/i);

    const nonStringChoice = validateFormValues(TEST_SCHEMA, { points: 201 });
    expect(nonStringChoice.ok).toBe(false);
    if (!nonStringChoice.ok) expect(nonStringChoice.errors.points).toBeTruthy();
  });
});

describe('DeviceDefinition transport type narrowing', () => {
  it('narrows ctx.link based on transport.kind without casts', () => {
    const noneDevice: Extract<DeviceDefinition, { transport: { kind: 'none' } }> = {
      id: 'sim',
      name: 'Sim',
      transport: { kind: 'none' },
      connect: async (ctx) => {
        expectTypeOf(ctx.link).toEqualTypeOf<null>();
        return makeDummySession();
      },
    };

    const serialDevice: Extract<DeviceDefinition, { transport: { kind: 'serial' } }> = {
      id: 'serial-vna',
      name: 'Serial VNA',
      transport: { kind: 'serial', match: [{ usbVendorId: 0x0483, usbProductId: 0x5740 }] },
      connect: async (ctx) => {
        expectTypeOf(ctx.link).toEqualTypeOf<SerialLink>();
        return makeDummySession();
      },
    };

    const wsDevice: Extract<DeviceDefinition, { transport: { kind: 'websocket' } }> = {
      id: 'ws-vna',
      name: 'WS VNA',
      transport: { kind: 'websocket', defaultPort: 8765 },
      connect: async (ctx) => {
        expectTypeOf(ctx.link).toEqualTypeOf<MessageLink>();
        return makeDummySession();
      },
    };

    const asDefinitions: readonly DeviceDefinition[] = [noneDevice, serialDevice, wsDevice];
    expect(asDefinitions.map((d) => d.transport.kind)).toEqual(['none', 'serial', 'websocket']);
  });
});
