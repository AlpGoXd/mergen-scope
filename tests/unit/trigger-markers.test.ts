import { describe, expect, it } from 'vitest';
import {
  formatTriggerValue, roundTriggerValue, stepTriggerValue, triggerPercent, triggerSettings, triggerTime,
} from '../../src/domain/trigger-markers';
import type { TriggerSetting } from '../../src/domain/trigger-markers';
import type { FormSchema } from '../../src/types/plugin';

const schema: FormSchema = {
  mode: { kind: 'choice', title: 'Mode', options: ['Edge', 'Off'], defaultValue: 'Edge' },
  position: { kind: 'number', title: 'Position', defaultValue: 50, min: 0, max: 100, unit: '%', marker: 'trigger-position' },
  level: { kind: 'number', title: 'Level', defaultValue: 0, min: -5, max: 5, unit: 'V', marker: 'trigger-level', shownWhen: { field: 'mode', values: ['Edge'] } },
  plain: { kind: 'number', title: 'Plain', defaultValue: 1 },
};

function setting(id: string): TriggerSetting {
  const found = triggerSettings(schema, {}).find((item) => item.fieldId === id);
  if (!found) throw new Error(`Expected ${id}.`);
  return found;
}

describe('trigger markers', () => {
  it('lists the marker fields the user can see, with current or default values', () => {
    expect(triggerSettings(schema, { level: 1.5 }).map(({ fieldId, value }) => [fieldId, value])).toEqual([['position', 50], ['level', 1.5]]);
    expect(triggerSettings(schema, { mode: 'Off' }).map(({ fieldId }) => fieldId)).toEqual(['position']);
    expect(triggerSettings(schema, { level: 'high' }).map(({ fieldId }) => fieldId)).toEqual(['position']);
  });

  it('converts between time and percent of the record, and lands exactly on zero', () => {
    const record = { start: -1.024e-3, end: 1.023e-3 };
    expect(triggerTime(record, 50)).toBe(0);
    expect(triggerTime(record, 0)).toBe(record.start);
    expect(triggerPercent(record, triggerTime(record, 20))).toBeCloseTo(20, 9);
    expect(triggerPercent({ start: 1, end: 1 }, 1)).toBe(0);
  });

  it('rounds a dragged value to what a pixel can show, snaps to round spots and keeps the limits', () => {
    expect(roundTriggerValue(setting('position'), 37.4321, 0.1)).toBe(37.4);
    expect(roundTriggerValue(setting('position'), 50.4, 0.1)).toBe(50);
    expect(roundTriggerValue(setting('position'), 140, 0.1)).toBe(100);
    expect(roundTriggerValue(setting('level'), 0.53871, 0.005)).toBe(0.54);
    expect(Object.is(roundTriggerValue(setting('level'), -0.02, 0.005), 0)).toBe(true);
    expect(roundTriggerValue(setting('level'), -9, 0.005)).toBe(-5);
    expect(roundTriggerValue({ ...setting('level'), integer: true }, 2.6, 0.005)).toBe(3);
  });

  it('steps with the arrow keys and writes the unit', () => {
    expect(stepTriggerValue(setting('position'), 1, false, 1)).toBe(51);
    expect(stepTriggerValue(setting('position'), -1, true, 1)).toBe(40);
    expect(stepTriggerValue(setting('level'), 1, false, 2)).toBe(0.01);
    expect(stepTriggerValue({ ...setting('level'), step: 0.25 }, -1, false, 2)).toBe(-0.25);
    expect(formatTriggerValue(setting('level'), -0.25)).toBe('\u22120.25 V');
  });
});
