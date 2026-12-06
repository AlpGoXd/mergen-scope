import { describe, expect, it } from 'vitest';
import { computeEye } from '../../src/domain/analysis/eye';
import { EYE_MASK_PRESETS, eyeMaskName, eyeMaskReference, resolveEyeMask } from '../../src/domain/analysis/eye/masks';
import {
  defaultMaskTemplate, maskSizeDimension, maskTemplateRegions, parseSavedEyeMask, validateMaskSize,
} from '../../src/domain/analysis/eye/mask-templates';
import { parseSavedMasks, renameSavedMask, SAVED_MASK_LIMIT } from '../../src/domain/analysis/eye/saved-masks';
import { readSavedMasks, writeSavedMasks } from '../../src/components/analysis/saved-masks-storage';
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

  it('uses the HDMI TP1 bar convention and follows the eye middle on a shifted capture', () => {
    const { time, value } = eyeSignal({ symbols: 256, samplesPerUI: 16 });
    const saved = {
      ...savedMask(), ...defaultMaskTemplate('rectangle', 'volts'), bars: { upper: 0.78, lower: -0.78 },
    };
    const tp1 = EYE_MASK_PRESETS.find(preset => preset.id === 'hdmi-tmds-tp1');
    expect(maskTemplateRegions(saved).slice(1)).toEqual(tp1?.testPoints.tx?.regions.slice(1));
    const result = computeEye({ time, value: value.map(v => (v + 1) * 1000) }, {
      mask: { id: `user:${saved.id}`, point: 'tx', csv: '', userMask: JSON.stringify(saved), voltsToTrace: 1000 },
    });
    const upper = result.mask?.regions.find(region => region.kind === 'upper');
    const lower = result.mask?.regions.find(region => region.kind === 'lower');
    expect(upper?.limit).toBeCloseTo(1780, -1);
    expect(lower?.limit).toBeCloseTo(220, -1);
  });

  it('marks normalized Octagon levels from zero and half-heights from the middle', () => {
    const octagon = defaultMaskTemplate('octagon', 'normalized');
    expect(maskSizeDimension(octagon, 'y1')).toEqual([0.5, 0, 0.5, 0.25]);
    expect(maskSizeDimension(octagon, 'y2')).toEqual([0.4, 0, 0.4, 0.28]);
    for (const shape of ['hexagon', 'rectangle'] as const) {
      const template = defaultMaskTemplate(shape, 'normalized');
      expect(maskSizeDimension(template, 'y1')).toEqual([0.5, 0.5, 0.5, 0.5 - template.params.y1]);
    }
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
    expect(parseSavedMasks('{')).toEqual([]);
    expect(parseSavedMasks(JSON.stringify({ version: 2, masks: [savedMask()] }))).toEqual([]);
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
    expect(parseSavedMasks(raw)).toEqual(valid.slice(0, SAVED_MASK_LIMIT));
    expect(parseSavedEyeMask({ ...savedMask(), name: '  My hex  ' })?.name).toBe('My hex');
  });
});

describe('Saved eye mask rename', () => {
  const first = savedMask();
  const second = savedMask(1);
  const masks = [first, second];

  it('trims names, allows a case-only change, and preserves the list order, geometry and note', () => {
    const renamed = { ...first, name: first.name.toUpperCase() };
    expect(renameSavedMask(masks, first.id, `  ${renamed.name}  `))
      .toEqual({ masks: [renamed, second], previous: first, renamed });
    expect(renameSavedMask(masks, first.id, first.name).masks).toBe(masks);
    expect(renameSavedMask(masks, first.id, 'x'.repeat(40)).renamed?.name).toHaveLength(40);
    expect(masks).toEqual([savedMask(), savedMask(1)]);
  });

  it('rejects blank, long, and duplicate names and missing IDs', () => {
    expect(renameSavedMask(masks, first.id, '  ').error).toBe('Enter a name.');
    expect(renameSavedMask(masks, first.id, 'x'.repeat(41)).error).toBeDefined();
    expect(renameSavedMask(masks, first.id, `  ${second.name.toUpperCase()}  `).error).toBe('A saved mask already has this name.');
    expect(renameSavedMask(masks, 'missing', 'New name').error).toBe('This mask is no longer saved.');
  });
});
