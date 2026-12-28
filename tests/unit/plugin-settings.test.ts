import { afterEach, describe, expect, it, vi } from 'vitest';
import { validatePluginManifest } from '../../src/domain/plugin-manifest';
import {
  PLUGIN_VALUES_STORAGE_KEY,
  carryReplacedPanelValues,
  hasPluginSettings,
  linkedSettingKeys,
  localContributionId,
  parseStoredPluginValues,
  pickRememberedValues,
  readStoredPluginValues,
  renameStoredPlugin,
  restoreFormValues,
  serialBaudRate,
  startingFormValues,
  withStoredContributionValues,
  withStoredPluginSettings,
  withoutStoredPlugin,
  writeStoredPluginValues,
} from '../../src/domain/plugin-settings';
import type { FormSchema } from '../../src/types/plugin';

const SETTINGS_SCHEMA: FormSchema = {
  general: { kind: 'section', title: 'General' },
  operator: { kind: 'text', title: 'Operator', defaultValue: 'Lab', maxLength: 20 },
  planned: { kind: 'frequency', title: 'Planned frequency', defaultValue: 28e6, min: 1e6, max: 1e9 },
  averages: { kind: 'number', title: 'Averages', defaultValue: 4, min: 1, max: 64, integer: true },
  mode: { kind: 'choice', title: 'Mode', defaultValue: 'Fast', options: ['Fast', 'Fine'] },
  verbose: { kind: 'boolean', title: 'Verbose', defaultValue: false },
};

const TARGET_SCHEMA: FormSchema = {
  // Same key + same kind as settings -> linked
  operator: { kind: 'text', title: 'Operator', defaultValue: 'Fallback', maxLength: 10 },
  planned: { kind: 'frequency', title: 'Planned', defaultValue: 50e6, min: 10e6, max: 500e6 },
  averages: { kind: 'number', title: 'Averages', defaultValue: 2, min: 1, max: 16, integer: true },
  // Same key, DIFFERENT kind as settings -> NOT linked
  mode: { kind: 'text', title: 'Mode label', defaultValue: 'custom' },
  // Unlinked fields
  points: { kind: 'choice', title: 'Points', defaultValue: '101', options: ['101', '201'] },
  drift: { kind: 'boolean', title: 'Drift', defaultValue: true },
  // Non-value fields
  status: { kind: 'readout', title: 'Status' },
  reset: { kind: 'action', title: 'Reset' },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('restoreFormValues', () => {
  it('overlays valid saved values onto defaults and silently drops invalid or unknown entries', () => {
    const restored = restoreFormValues(SETTINGS_SCHEMA, {
      operator: 'Bench 2',
      planned: 145e6,
      averages: 16,
      mode: 'Fine',
      verbose: true,
      unknownKey: 'drop-me',
      general: 'section-ignored',
    });
    expect(restored).toEqual({
      operator: 'Bench 2',
      planned: 145e6,
      averages: 16,
      mode: 'Fine',
      verbose: true,
    });
    expect(Object.hasOwn(restored, 'unknownKey')).toBe(false);
    expect(Object.hasOwn(restored, 'general')).toBe(false);

    // Each field that fails validation falls back to its own default while valid siblings stay.
    const partial = restoreFormValues(SETTINGS_SCHEMA, {
      operator: 'x'.repeat(21),
      planned: -5,
      averages: 2.5,
      mode: 'RemovedOption',
      verbose: 'true',
    });
    expect(partial).toEqual({
      operator: 'Lab',
      planned: 28e6,
      averages: 4,
      mode: 'Fast',
      verbose: false,
    });
  });

  it('handles junk or non-plain saved values without throwing', () => {
    for (const junk of [undefined, null, 'bad', 42, [], new Date()]) {
      expect(restoreFormValues(SETTINGS_SCHEMA, junk)).toEqual({
        operator: 'Lab',
        planned: 28e6,
        averages: 4,
        mode: 'Fast',
        verbose: false,
      });
    }
  });
});

describe('declarative setting linking and startingFormValues', () => {
  it('identifies only value-bearing fields with matching key and kind', () => {
    const linked = linkedSettingKeys(TARGET_SCHEMA, SETTINGS_SCHEMA);
    expect([...linked].sort()).toEqual(['averages', 'operator', 'planned']);
    expect(linked.has('mode')).toBe(false);
    expect(linked.has('points')).toBe(false);
    expect(linkedSettingKeys(TARGET_SCHEMA, undefined).size).toBe(0);
  });

  it('starts linked fields from the setting (ignoring remembered values) and unlinked fields from remembered values', () => {
    const values = startingFormValues(TARGET_SCHEMA, {
      settingsSchema: SETTINGS_SCHEMA,
      settings: { operator: 'Alice', planned: 144e6, averages: 8, mode: 'Fine' },
      remembered: {
        operator: 'OldRem',
        planned: 200e6,
        averages: 12,
        mode: 'remembered-mode-text',
        points: '201',
        drift: false,
      },
    });
    expect(values).toEqual({
      operator: 'Alice',
      planned: 144e6,
      averages: 8,
      mode: 'remembered-mode-text',
      points: '201',
      drift: false,
    });
  });

  it('falls back to the field default when a linked setting value does not validate for that field', () => {
    const values = startingFormValues(TARGET_SCHEMA, {
      settingsSchema: SETTINGS_SCHEMA,
      // All three are valid in SETTINGS_SCHEMA, but violate TARGET_SCHEMA's tighter constraints.
      settings: { operator: 'LongOperatorName', planned: 2e6, averages: 32 },
      // Remembered values for linked fields must still be ignored.
      remembered: { operator: 'Short', planned: 100e6, averages: 4, points: '999', drift: false },
    });
    expect(values).toEqual({
      operator: 'Fallback',
      planned: 50e6,
      averages: 2,
      mode: 'custom',
      points: '101', // invalid remembered choice '999' dropped silently
      drift: false,
    });
  });

  it('excludes linked fields and invalid values when picking remembered values', () => {
    const picked = pickRememberedValues(TARGET_SCHEMA, SETTINGS_SCHEMA, {
      operator: 'Alice',
      planned: 144e6,
      averages: 8,
      mode: 'saved-label',
      points: '201',
      drift: false,
      status: 'ignored',
      reset: true,
    });
    expect(picked).toEqual({
      mode: 'saved-label',
      points: '201',
      drift: false,
    });

    const withInvalid = pickRememberedValues(TARGET_SCHEMA, SETTINGS_SCHEMA, {
      mode: 'ok',
      points: 'invalid-choice',
      drift: 'not-bool' as unknown as boolean,
    });
    expect(withInvalid).toEqual({ mode: 'ok' });
  });
});

describe('carryReplacedPanelValues (runtime setPanel)', () => {
  it('keeps valid current values on unchanged kinds, drops invalid ones, and restores remembered/linked values on new fields', () => {
    const prev: FormSchema = {
      gain: { kind: 'number', title: 'Gain', defaultValue: 1, min: 0, max: 10 },
      offset: { kind: 'number', title: 'Offset', defaultValue: 0, min: 0, max: 10 },
      averages: { kind: 'number', title: 'Averages', defaultValue: 2, min: 1, max: 64, integer: true },
      mode: { kind: 'choice', title: 'Mode', defaultValue: 'A', options: ['A', 'B'] },
    };
    const next: FormSchema = {
      gain: { kind: 'number', title: 'Gain', defaultValue: 1, min: 0, max: 10 },
      // Constraint tightened: current 8 is no longer valid -> drops to default 0 (not earlier remembered 4)
      offset: { kind: 'number', title: 'Offset', defaultValue: 0, min: 0, max: 5 },
      // Linked field tightened: current 32 invalid -> falls back to linked setting 8 (valid for max 16)
      averages: { kind: 'number', title: 'Averages', defaultValue: 2, min: 1, max: 16, integer: true },
      // Kind changed from choice to text -> restores remembered text
      mode: { kind: 'text', title: 'Mode', defaultValue: 'default-text' },
      // Newly added unlinked field -> restores valid remembered value
      points: { kind: 'choice', title: 'Points', defaultValue: '101', options: ['101', '201'] },
      // Newly added unlinked field with invalid remembered value -> drops to default
      span: { kind: 'number', title: 'Span', defaultValue: 50, min: 10, max: 100 },
      // Newly added linked field -> starts from plugin setting, ignoring remembered
      operator: { kind: 'text', title: 'Operator', defaultValue: 'DevDefault', maxLength: 20 },
    };

    const result = carryReplacedPanelValues(prev, next, {
      gain: 6,
      offset: 8,
      averages: 32,
      mode: 'B',
    }, {
      settingsSchema: SETTINGS_SCHEMA,
      settings: { averages: 8, operator: 'Bench 9' },
      remembered: {
        offset: 4,
        mode: 'remembered-text',
        points: '201',
        span: 999,
        operator: 'IgnoredRemembered',
      },
    });

    expect(result).toEqual({
      gain: 6,
      offset: 0,
      averages: 8,
      mode: 'remembered-text',
      points: '201',
      span: 50,
      operator: 'Bench 9',
    });
  });
});

describe('stored plugin values persistence and sanitization', () => {
  it('sanitizes junk JSON, non-plain shapes, invalid scalars, and reserved keys', () => {
    expect(parseStoredPluginValues(null)).toEqual({});
    expect(parseStoredPluginValues('{not-json')).toEqual({});
    expect(parseStoredPluginValues('[]')).toEqual({});
    expect(parseStoredPluginValues('"text"')).toEqual({});

    const raw = JSON.stringify({
      __proto__: { settings: { a: 1 } },
      constructor: { settings: { a: 1 } },
      empty: { settings: {}, devices: { d1: {} } },
      valid: {
        settings: { ok: 'yes', num: 3, bad: [1, 2], nil: null, prototype: 'drop' },
        devices: { dev1: { gain: 5, nested: { x: 1 } }, badDev: 'nope' },
        exporters: { exp1: { header: 'Run 1', flag: true } },
      },
    });
    expect(parseStoredPluginValues(raw)).toEqual({
      valid: {
        settings: { ok: 'yes', num: 3 },
        devices: { dev1: { gain: 5 } },
        exporters: { exp1: { header: 'Run 1', flag: true } },
      },
    });
  });

  it('updates, renames, and deletes plugin entries cleanly', () => {
    let store = withStoredPluginSettings({}, 'alpha', { operator: 'Bench 1' });
    store = withStoredContributionValues(store, 'alpha', 'devices', 'd1', { gain: 7 });
    store = withStoredContributionValues(store, 'alpha', 'exporters', 'e1', { tag: 'v1' });
    store = withStoredPluginSettings(store, 'beta', { operator: 'Other' });

    expect(store['alpha']).toEqual({
      settings: { operator: 'Bench 1' },
      devices: { d1: { gain: 7 } },
      exporters: { e1: { tag: 'v1' } },
    });

    // Dropping a linked key strips it from previously stored contribution values.
    store = withStoredContributionValues(store, 'alpha', 'devices', 'd1', { points: '201' }, new Set(['gain']));
    expect(store['alpha']?.devices?.['d1']).toEqual({ points: '201' });

    // Rename moves stored data from oldId to newId.
    const renamed = renameStoredPlugin(store, 'alpha', 'alpha-v2');
    expect(renamed['alpha']).toBeUndefined();
    expect(renamed['alpha-v2']?.settings).toEqual({ operator: 'Bench 1' });

    // Remove deletes only the removed plugin.
    const removed = withoutStoredPlugin(renamed, 'alpha-v2');
    expect(removed['alpha-v2']).toBeUndefined();
    expect(removed['beta']?.settings).toEqual({ operator: 'Other' });
  });

  it('handles unavailable localStorage without throwing and writes under one key', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('quota'); },
      removeItem: () => { throw new Error('denied'); },
    });
    expect(readStoredPluginValues()).toEqual({});
    expect(() => writeStoredPluginValues({ a: { settings: { x: 1 } } })).not.toThrow();
    expect(() => writeStoredPluginValues({})).not.toThrow();

    const backing = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => backing.set(key, value),
      removeItem: (key: string) => backing.delete(key),
    });
    writeStoredPluginValues({ a: { settings: { x: 1 } } });
    expect([...backing.keys()]).toEqual([PLUGIN_VALUES_STORAGE_KEY]);
    expect(readStoredPluginValues()).toEqual({ a: { settings: { x: 1 } } });
    writeStoredPluginValues({});
    expect(backing.has(PLUGIN_VALUES_STORAGE_KEY)).toBe(false);
  });

  it('detects whether a settings schema has editable fields and strips plugin ID prefixes', () => {
    expect(hasPluginSettings(undefined)).toBe(false);
    expect(hasPluginSettings({})).toBe(false);
    expect(hasPluginSettings({ s: { kind: 'section', title: 'Only heading' } })).toBe(false);
    expect(hasPluginSettings(SETTINGS_SCHEMA)).toBe(true);
    expect(localContributionId('my-plugin', 'my-plugin/dev1')).toBe('dev1');
    expect(localContributionId('my-plugin', 'dev1')).toBe('dev1');
  });
});

describe('plugin manifest validation for settings', () => {
  const baseManifest = {
    id: 'with-settings',
    name: 'With Settings',
    version: '1.0.0',
    apiVersion: 1,
    author: 'Tests',
    description: 'Declares top-level plugin settings.',
    contributes: {
      exporters: [{ id: 'txt', title: 'Text (.txt)', fileExtension: '.txt' }],
    },
  };

  it('accepts valid settings, strips extra properties, and omits settings when absent', () => {
    const without = validatePluginManifest(baseManifest);
    expect(without.ok).toBe(true);
    if (without.ok) expect(without.manifest.settings).toBeUndefined();

    const withSettings = validatePluginManifest({
      ...baseManifest,
      settings: {
        sec: { kind: 'section', title: 'Defaults', extra: true },
        mode: { kind: 'choice', title: 'Mode', options: ['A', 'B'], defaultValue: 'A' },
        gain: {
          kind: 'number',
          title: 'Gain',
          defaultValue: 2,
          min: 0,
          max: 10,
          step: 0.5,
          unit: 'dB',
          shownWhen: { field: 'mode', values: ['B'] },
          extra: 'drop',
        },
        freq: { kind: 'frequency', title: 'Center', defaultValue: 1e9, min: 0, max: 6e9 },
        flag: { kind: 'boolean', title: 'Enabled', defaultValue: true },
        note: { kind: 'text', title: 'Note', defaultValue: 'ok', maxLength: 40 },
      },
    });
    expect(withSettings.ok).toBe(true);
    if (withSettings.ok) {
      expect(withSettings.manifest.settings).toEqual({
        sec: { kind: 'section', title: 'Defaults' },
        mode: { kind: 'choice', title: 'Mode', options: ['A', 'B'], defaultValue: 'A' },
        gain: {
          kind: 'number',
          title: 'Gain',
          defaultValue: 2,
          min: 0,
          max: 10,
          step: 0.5,
          unit: 'dB',
          shownWhen: { field: 'mode', values: ['B'] },
        },
        freq: { kind: 'frequency', title: 'Center', defaultValue: 1e9, min: 0, max: 6e9 },
        flag: { kind: 'boolean', title: 'Enabled', defaultValue: true },
        note: { kind: 'text', title: 'Note', defaultValue: 'ok', maxLength: 40 },
      });
    }
  });

  it('rejects readout, action, marker, and invalid schemas in plugin settings', () => {
    for (const badSettings of [
      null,
      'not-an-object',
      { r: { kind: 'readout', title: 'Temp' } },
      { a: { kind: 'action', title: 'Run' } },
      { t: { kind: 'number', title: 'Trig', defaultValue: 50, min: 0, max: 100, marker: 'trigger-position' } },
      { bad: { kind: 'number', title: 'Out of range', defaultValue: 20, min: 0, max: 10 } },
      Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`f${i}`, { kind: 'boolean', title: `F${i}`, defaultValue: false }])),
    ]) {
      expect(validatePluginManifest({ ...baseManifest, settings: badSettings }).ok).toBe(false);
    }
  });
});

describe('serialBaudRate', () => {
  const choice = { baudRate: { kind: 'choice', title: 'Baud rate', options: ['9600', '115200'], defaultValue: '115200' } } as const;

  it('takes the saved setting, and the declared speed without one', () => {
    expect(serialBaudRate(115200, choice, { baudRate: '9600' })).toBe(9600);
    expect(serialBaudRate(57600, choice, {})).toBe(115200);
    expect(serialBaudRate(57600, undefined, { baudRate: '9600' })).toBe(57600);
    expect(serialBaudRate(115200, choice, { baudRate: 'fast' })).toBe(115200);
    expect(serialBaudRate(115200, { baudRate: { kind: 'number', title: 'Baud rate', defaultValue: 57600 } }, { baudRate: 38400 })).toBe(38400);
  });

  it('keeps the declared speed when the setting is out of range, non-integer, non-numeric or another field kind', () => {
    expect(serialBaudRate(115200, { baudRate: { kind: 'number', title: 'Baud rate', defaultValue: 5 } }, {})).toBe(115200);
    expect(serialBaudRate(115200, { baudRate: { kind: 'number', title: 'Baud rate', defaultValue: 9600.5 } }, {})).toBe(115200);
    expect(serialBaudRate(115200, { baudRate: { kind: 'choice', title: 'Baud rate', options: ['9600', 'fast'], defaultValue: 'fast' } }, {})).toBe(115200);
    expect(serialBaudRate(115200, { baudRate: { kind: 'text', title: 'Baud rate', defaultValue: '9600' } }, { baudRate: '9600' })).toBe(115200);
  });
});
