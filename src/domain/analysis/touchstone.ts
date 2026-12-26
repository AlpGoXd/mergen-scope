import { abs } from '../complex';
import { computeTwoPortStability } from '../touchstone-math';
import type { TouchstoneContext } from '../../types/analysis';
import type { Complex, TouchstoneSample } from '../../types/touchstone';

export interface ScalarPoint {
  readonly freq: number;
  readonly value: number;
}

export interface VswrSummary {
  readonly min: ScalarPoint;
  readonly max: ScalarPoint;
  readonly average: number;
  readonly count: number;
}

export interface ReturnLossSummary {
  readonly min: ScalarPoint;
  readonly max: ScalarPoint;
  readonly average: number;
  readonly count: number;
}

export interface ReciprocityIsolationSummary {
  readonly reciprocityError: ScalarPoint;
  /** Lowest -20 log|S12| (port 2 back into port 1): S21 is the wanted path, so it says nothing about isolation. */
  readonly worstIsolationDb: ScalarPoint;
  readonly averageReciprocityErrorDb: number;
  readonly count: number;
}

export interface StabilitySummary {
  readonly minK: ScalarPoint;
  readonly minMu1: ScalarPoint;
  readonly minMu2: ScalarPoint;
  readonly minDelta: ScalarPoint;
  readonly maxDelta: ScalarPoint;
  readonly unstableCount: number;
  readonly count: number;
}

function getCell(sample: TouchstoneSample, row: number, col: number): Complex | null {
  const sampleRow = sample.sMatrix[row];
  if (!sampleRow) return null;
  return sampleRow[col] ?? null;
}

function minPoint(points: readonly ScalarPoint[]): ScalarPoint | null {
  let min = points[0];
  if (min === undefined) return null;
  for (const p of points) {
    if (p.value < min.value) min = p;
  }
  return min;
}

function maxPoint(points: readonly ScalarPoint[]): ScalarPoint | null {
  let max = points[0];
  if (max === undefined) return null;
  for (const p of points) {
    if (p.value > max.value) max = p;
  }
  return max;
}

function average(points: readonly ScalarPoint[]): number {
  if (points.length === 0) return 0;
  let total = 0;
  for (const p of points) total += p.value;
  return total / points.length;
}

function toMagnitudeDb(magnitude: number): number {
  if (!Number.isFinite(magnitude) || magnitude <= 0) return -300;
  return 20 * Math.log10(magnitude);
}

export function computeReciprocityIsolation(
  context: TouchstoneContext | null,
): ReciprocityIsolationSummary | null {
  if (!context?.network?.samples || context.network.portCount < 2) return null;

  const reciprocityError: ScalarPoint[] = [];
  const isolation: ScalarPoint[] = [];

  for (const sample of context.network.samples) {
    const s21 = getCell(sample, 1, 0);
    const s12 = getCell(sample, 0, 1);
    if (!s21 || !s12) continue;

    const s21Db = toMagnitudeDb(abs(s21));
    const s12Db = toMagnitudeDb(abs(s12));
    reciprocityError.push({ freq: sample.freq, value: Math.abs(s21Db - s12Db) });

    isolation.push({ freq: sample.freq, value: -s12Db });
  }

  const worstReciprocity = maxPoint(reciprocityError);
  const worstIsolation = minPoint(isolation);
  if (!worstReciprocity || !worstIsolation) return null;

  return {
    reciprocityError: worstReciprocity,
    worstIsolationDb: worstIsolation,
    averageReciprocityErrorDb: average(reciprocityError),
    count: reciprocityError.length,
  };
}

export function computeStabilityFactors(context: TouchstoneContext | null): StabilitySummary | null {
  if (!context?.network?.samples || context.network.portCount !== 2) return null;

  const kPoints: ScalarPoint[] = [];
  const mu1Points: ScalarPoint[] = [];
  const mu2Points: ScalarPoint[] = [];
  const deltaPoints: ScalarPoint[] = [];
  let unstableCount = 0;

  for (const sample of context.network.samples) {
    const stability = computeTwoPortStability(sample.sMatrix);
    if (!stability) continue;
    deltaPoints.push({ freq: sample.freq, value: stability.deltaAbs });
    if (!stability.unconditional) unstableCount += 1;
    kPoints.push({ freq: sample.freq, value: stability.kFactor });
    mu1Points.push({ freq: sample.freq, value: stability.mu1 });
    mu2Points.push({ freq: sample.freq, value: stability.mu2 });
  }

  const minK = minPoint(kPoints);
  const minMu1 = minPoint(mu1Points);
  const minMu2 = minPoint(mu2Points);
  const minDelta = minPoint(deltaPoints);
  const maxDelta = maxPoint(deltaPoints);
  if (!minK || !minMu1 || !minMu2 || !minDelta || !maxDelta) return null;

  return {
    minK,
    minMu1,
    minMu2,
    minDelta,
    maxDelta,
    unstableCount,
    count: kPoints.length,
  };
}
