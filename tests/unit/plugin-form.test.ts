import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  defaultFormValues, formatReadoutValue, isFormFieldConditionMet, parseFormNumberText, readoutFieldIds,
  stepFormNumber, stepFormNumberText, validateFormValues, validateReadoutValues, visibleFormFieldIds,
} from '../../src/domain/plugin-form';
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
      transport: { kind: 'serial', baudRate: 115200, match: [{ usbVendorId: 0x0483, usbProductId: 0x5740 }] },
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

describe('readout values', () => {
  const schema: FormSchema = {
    gain: { kind: 'number', title: 'Gain', defaultValue: 1 },
    battery: { kind: 'readout', title: 'Battery', unit: '%' },
    status: { kind: 'readout', title: 'Calibration' },
  };

  it('lists readout IDs and keeps readouts out of defaults and validated settings', () => {
    expect(readoutFieldIds(schema)).toEqual(['battery', 'status']);
    expect(defaultFormValues(schema)).toEqual({ gain: 1 });
    expect(validateFormValues(schema, { gain: 2, battery: 50 })).toEqual({ ok: true, values: { gain: 2 } });
  });

  it('accepts text, finite numbers, booleans and null for readout fields of the panel', () => {
    expect(validateReadoutValues({ battery: 87, status: 'Valid' }, schema)).toEqual({
      ok: true, values: { battery: 87, status: 'Valid' },
    });
    expect(validateReadoutValues({ status: true, battery: null }, schema)).toEqual({
      ok: true, values: { status: true, battery: null },
    });
    expect(validateReadoutValues({ anything: 1 })).toEqual({ ok: true, values: { anything: 1 } });
  });

  it.each([
    [null, 'Readouts must be an object.'],
    [[1], 'Readouts must be an object.'],
    [{ gain: 1 }, '"gain" is not a readout field in the panel.'],
    [{ missing: 1 }, '"missing" is not a readout field in the panel.'],
    [{ battery: Number.POSITIVE_INFINITY }, 'Readout "battery" must be text up to 120 characters, a finite number, true/false or null.'],
    [{ status: 'x'.repeat(121) }, 'Readout "status" must be text up to 120 characters, a finite number, true/false or null.'],
    [{ status: { nested: true } }, 'Readout "status" must be text up to 120 characters, a finite number, true/false or null.'],
  ])('refuses %j', (value, reason) => {
    expect(validateReadoutValues(value, schema)).toEqual({ ok: false, reason });
  });

  it('refuses more than 40 entries and invalid IDs before the panel is known', () => {
    const many = Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`r${i}`, i]));
    expect(validateReadoutValues(many)).toEqual({ ok: false, reason: 'At most 40 readouts can be set at once.' });
    expect(validateReadoutValues({ 'bad id': 1 })).toEqual({ ok: false, reason: 'Invalid readout ID "bad id".' });
  });

  it('formats values for display', () => {
    expect(formatReadoutValue(87)).toBe('87');
    expect(formatReadoutValue(23.456789)).toBe('23.4568');
    expect(formatReadoutValue(-4.5)).toBe('\u22124.5');
    expect(formatReadoutValue(true)).toBe('Yes');
    expect(formatReadoutValue(false)).toBe('No');
    expect(formatReadoutValue('Valid')).toBe('Valid');
  });
});

describe('shownWhen and section visibility', () => {
  const schema: FormSchema = {
    mode: { kind: 'choice', title: 'Mode', options: ['CW', 'Pulse', 'Burst'], defaultValue: 'CW' },
    advanced: { kind: 'boolean', title: 'Advanced', defaultValue: false },
    pulseHeading: { kind: 'section', title: 'Pulse settings' },
    width: {
      kind: 'number',
      title: 'Pulse width',
      defaultValue: 10,
      min: 1,
      max: 100,
      shownWhen: { field: 'mode', values: ['Pulse', 'Burst'] },
    },
    label: {
      kind: 'text',
      title: 'Burst label',
      defaultValue: '',
      shownWhen: { field: 'mode', values: ['Burst'] },
    },
    advancedHeading: { kind: 'section', title: 'Advanced' },
    notes: {
      kind: 'text',
      title: 'Notes',
      defaultValue: '',
      maxLength: 20,
      shownWhen: { field: 'advanced', values: [true] },
    },
    emptyHeading: { kind: 'section', title: 'Empty' },
  };

  it('hides dependent fields and sections whose fields are all hidden', () => {
    expect(visibleFormFieldIds(schema, { mode: 'CW', advanced: false })).toEqual(['mode', 'advanced']);
    expect(visibleFormFieldIds(schema, {})).toEqual(['mode', 'advanced']);
    expect(visibleFormFieldIds(schema, { mode: 'Pulse', advanced: false })).toEqual([
      'mode', 'advanced', 'pulseHeading', 'width',
    ]);
    expect(visibleFormFieldIds(schema, { mode: 'Burst', advanced: true })).toEqual([
      'mode', 'advanced', 'pulseHeading', 'width', 'label', 'advancedHeading', 'notes',
    ]);
  });

  it('reveals a hidden field and its section when that hidden field has an error', () => {
    expect(
      visibleFormFieldIds(schema, { mode: 'CW', advanced: false, width: 999 }, { width: 'Pulse width must be at most 100.' }),
    ).toEqual(['mode', 'advanced', 'pulseHeading', 'width']);

    expect(
      visibleFormFieldIds(schema, { mode: 'CW', advanced: false, notes: 'x'.repeat(30) }, { notes: 'Notes must be text up to 20 characters.' }),
    ).toEqual(['mode', 'advanced', 'advancedHeading', 'notes']);
  });

  it('falls back to defaultValue when the controlling field has an invalid runtime type', () => {
    const pulseField = schema['width'];
    if (!pulseField) throw new Error('Missing width field');
    expect(isFormFieldConditionMet(pulseField, schema, { mode: 42 })).toBe(false);
    expect(isFormFieldConditionMet(pulseField, schema, { mode: 'Pulse' })).toBe(true);
  });

  it('respects shownWhen placed directly on a section and hides consecutive empty sections', () => {
    const withConditionalSection: FormSchema = {
      flag: { kind: 'boolean', title: 'Flag', defaultValue: false },
      emptyOne: { kind: 'section', title: 'Empty 1' },
      conditionalSec: { kind: 'section', title: 'Details', shownWhen: { field: 'flag', values: [true] } },
      alwaysVisible: { kind: 'text', title: 'Title', defaultValue: '' },
    };
    expect(visibleFormFieldIds(withConditionalSection, { flag: false })).toEqual(['flag', 'alwaysVisible']);
    expect(visibleFormFieldIds(withConditionalSection, { flag: true })).toEqual(['flag', 'conditionalSec', 'alwaysVisible']);
  });
});

describe('stepFormNumber and parseFormNumberText', () => {
  it('steps without floating-point leftovers and normalizes negative zero', () => {
    expect(stepFormNumber(0.1, 0.2, 1)).toBe(0.3);
    expect(stepFormNumber(0.3, 0.1, -1)).toBe(0.2);
    expect(stepFormNumber(0.15, 0.05, 1)).toBe(0.2);
    expect(stepFormNumber(-0.1, 0.1, 1)).toBe(0);
    expect(Object.is(stepFormNumber(-0.1, 0.1, 1), -0)).toBe(false);
    expect(stepFormNumber(1e-7, 2e-7, 1)).toBe(3e-7);
    expect(stepFormNumber(0.1, 0.14, 1, { large: true })).toBe(1.5);
  });

  it('clamps stepped results to min and max', () => {
    expect(stepFormNumber(9.5, 1, 1, { min: 0, max: 10 })).toBe(10);
    expect(stepFormNumber(0.5, 1, -1, { min: 0, max: 10 })).toBe(0);
    expect(stepFormNumber(5, 2, 1, { min: 0, max: 10, large: true })).toBe(10);
    expect(stepFormNumber(5, 2, -1, { min: 0, max: 10, large: true })).toBe(0);
  });

  it('parses and steps number input strings with optional units and Unicode minus', () => {
    expect(parseFormNumberText('\u221210.5 dBm', 'dBm')).toBe(-10.5);
    expect(parseFormNumberText('  ', 'dBm')).toBeNull();
    expect(parseFormNumberText('abc', 'dBm')).toBeNull();
    expect(stepFormNumberText('0.1 dB', 0.2, 1, { unit: 'dB', min: 0, max: 1 })).toBe('0.3');
    expect(stepFormNumberText('0.9 dB', 0.2, 1, { unit: 'dB', min: 0, max: 1 })).toBe('1');
    expect(stepFormNumberText('not-a-number', 0.2, 1)).toBeNull();
  });
});
