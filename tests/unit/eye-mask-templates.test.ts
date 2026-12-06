import { describe, expect, it } from 'vitest';
import { computeEye } from '../../src/domain/analysis/eye';
import { EYE_MASK_PRESETS, eyeMaskName, eyeMaskReference, resolveEyeMask } from '../../src/domain/analysis/eye/masks';
import {
  defaultMaskTemplate, maskTemplateRegions, parseSavedEyeMask, validateMaskSize,
} from '../../src/domain/analysis/eye/mask-templates';
import { readSavedMasks, SAVED_MASK_LIMIT, writeSavedMasks } from '../../src/domain/analysis/eye/saved-masks';
import { eyeSignal } from './eye-signal';

const savedMask = (index = 0) => ({
  id: `mask-${index}`, name: `My hex ${index}`, note: 'Lab limits', ...defaultMaskTemplate('hexagon', 'normalized'),
});

describe('Eye mask templates', () => {
  it.each([['hexagon', 'stm-1'], ['rectangle', 'stm-16'], ['octagon', '10gbase']] as const)(
    'builds the exact %s polygon and bars from %s', (shape, presetId) => {
      const { params, bars } = defaultMaskTemplate(shape, 'normalized');
      const { template, errors } = validateMaskSize(shape, 'normalized', params, bars);
      expect(errors).toEqual({});
      if (!template) throw new Error('Missing template');
      const preset = EYE_MASK_PRESETS.find(item => item.id === presetId);
      expect(maskTemplateRegions(template)).toEqual(preset?.testPoints.tx?.regions);
    },
  );

  it('rejects invalid dimensions, degenerate shapes and intersecting bars', () => {
    expect(validateMaskSize('rectangle', 'normalized', { x1: 0.5, y1: 0 }, null)).toEqual({
      errors: { x1: expect.any(String), y1: expect.any(String) },
    });
    expect(validateMaskSize('hexagon', 'normalized', { x1: 0.3, x2: 0.2, y1: NaN }, null).errors)
      .toEqual({ x2: expect.any(String), y1: expect.any(String) });
    expect(validateMaskSize('octagon', 'normalized', { x1: 0.25, x2: 0.4, y1: 0.25, y2: 0.25 }, null).errors)
      .toEqual({ y2: expect.any(String) });
    expect(validateMaskSize('rectangle', 'normalized', { x1: 0.4, y1: 0.7 }, { upper: 0.1, lower: Infinity }).errors)
      .toEqual({ upper: expect.any(String), lower: expect.any(String) });
    expect(validateMaskSize('hexagon', 'volts', { x1: 0.15, x2: 0.35, y1: 0.3 }, { upper: 0.3, lower: -0.1 }).errors)
      .toEqual({ upper: expect.any(String), lower: expect.any(String) });
  });

  it('resolves the card copy and its reference without a library entry', () => {
    const mask = savedMask();
    const id = `user:${mask.id}`;
    const copy = JSON.stringify(mask);
    expect(resolveEyeMask(id, 'rx', '', undefined, copy)).toEqual({
      name: mask.name, amplitude: mask.amplitude, reference: mask.note,
      test: { rule: { type: 'zero-hits' }, regions: maskTemplateRegions(mask) },
    });
    expect(resolveEyeMask(id, 'tx', '')).toBeUndefined();
    expect(resolveEyeMask('user:other-id', 'tx', '', undefined, copy)).toBeUndefined();
    expect(eyeMaskName(id, copy)).toBe(mask.name);
    expect(eyeMaskReference(id, copy)).toBe(mask.note);
    expect(eyeMaskReference(id, JSON.stringify({ ...mask, note: undefined }))).toBe('Made with New mask');
  });

  it('keeps voltage bars absolute on a shifted capture with millivolt units', () => {
    const { time, value } = eyeSignal({ symbols: 256, samplesPerUI: 16 });
    const saved = {
      ...savedMask(), ...defaultMaskTemplate('rectangle', 'volts'), bars: { upper: 2, lower: -0.5 },
    };
    const result = computeEye({ time, value: value.map(v => (v + 1) * 1000) }, {
      mask: { id: `user:${saved.id}`, point: 'tx', csv: '', userMask: JSON.stringify(saved), voltsToTrace: 1000 },
    });
    const upper = result.mask?.regions.find(region => region.kind === 'upper');
    const lower = result.mask?.regions.find(region => region.kind === 'lower');
    expect(upper?.limit).toBeCloseTo(2000);
    expect(lower?.limit).toBeCloseTo(-500);
  });
});

describe('Saved eye mask storage', () => {
  it('round trips versioned parameters without points', () => {
    let raw: string | null = null;
    const storage = { setItem: (_key: string, value: string) => { raw = value; }, getItem: () => raw };
    expect(readSavedMasks(storage)).toEqual([]);
    const mask = savedMask();
    writeSavedMasks([mask], storage);
    expect(raw).toBe(JSON.stringify({ version: 1, masks: [mask] }));
    expect(readSavedMasks(storage)).toEqual([mask]);
  });

  it('handles corrupt keys and storage errors', () => {
    expect(readSavedMasks({ getItem: () => '{' })).toEqual([]);
    expect(readSavedMasks({ getItem: () => JSON.stringify({ version: 2, masks: [savedMask()] }) })).toEqual([]);
    const throws = () => { throw new Error('Storage unavailable'); };
    expect(readSavedMasks({ getItem: throws })).toEqual([]);
    expect(() => writeSavedMasks([savedMask()], { setItem: throws })).not.toThrow();
  });

  it('drops invalid and duplicate entries and caps the valid list', () => {
    const valid = Array.from({ length: SAVED_MASK_LIMIT + 2 }, (_, index) => savedMask(index));
    const invalid = [{ ...savedMask(), name: '  ' }, { ...savedMask(), note: 'x'.repeat(201) },
      { ...savedMask(), params: { x1: 0.5, y1: 0.25 } }, null];
    const duplicate = { ...savedMask(), id: 'duplicate', name: 'MY HEX 0' };
    const raw = JSON.stringify({ version: 1, masks: [...invalid, savedMask(), duplicate, ...valid] });
    expect(readSavedMasks({ getItem: () => raw })).toEqual(valid.slice(0, SAVED_MASK_LIMIT));
    expect(parseSavedEyeMask({ ...savedMask(), name: '  My hex  ' })?.name).toBe('My hex');
  });
});
