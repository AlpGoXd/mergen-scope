import { expect, it } from 'vitest';
import { middleEllipsis } from '../../src/domain/middle-ellipsis';

const measure = (text: string) => Array.from(text).length * 5;

it('keeps a name that fits at its full width', () => {
  expect(middleEllipsis('CH1.csv', 35, measure)).toBe('CH1.csv');
});

it('keeps both ends and uses the available width', () => {
  expect(middleEllipsis('eye-prbs7-nrz-long-CH2', 45, measure)).toBe('eye-…-CH2');
});

it('keeps about 55 percent of the retained characters at the start', () => {
  const name = 'abcdefghijklmnopqrstuvwxyz';
  expect(middleEllipsis(name, 105, measure)).toBe('abcdefghijk…rstuvwxyz');
});

it('keeps one character from each end when the budget is tiny', () => {
  expect(middleEllipsis('abc', 5, measure)).toBe('a…c');
  expect(middleEllipsis('📡 channel 2', 0, measure)).toBe('📡…2');
  expect(middleEllipsis('ab', -1, measure)).toBe('…');
});

it('keeps empty names empty', () => {
  expect(middleEllipsis('', 0, measure)).toBe('');
});
