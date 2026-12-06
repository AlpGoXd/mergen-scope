import type {
  Complex,
  ComplexMatrix,
  MixedModeConfig,
  MixedModePair,
  MixedModePort,
  MixedModePreset,
} from '../../types/touchstone';
import { add, cloneComplex, cx, mul } from '../complex';
import {
  makeComplexMatrix,
  matrixIdentity,
  matrixInverse,
  matrixMultiply,
  matrixSubtract,
} from '../touchstone-math';

const INV_SQRT2 = Math.SQRT1_2;

function scaleComplex(c: Complex | null | undefined, factor: number): Complex {
  const value = c ?? cx(0, 0);
  return cx(value.re * factor, value.im * factor);
}

/** Build the default Adjacent or Through port-pairing config for a given port count. */
export function defaultMixedModeConfig(
  portCount: number,
  preset: Exclude<MixedModePreset, 'custom'> = 'adjacent',
): MixedModeConfig {
  const n = Math.max(0, Math.floor(portCount));
  const pairCount = Math.floor(n / 2);
  const pairs: MixedModePair[] = [];
  if (preset === 'through' && pairCount >= 2) {
    for (let i = 0; i < pairCount; i++) {
      pairs.push({ pos: i + 1, neg: pairCount + i + 1 });
    }
  } else {
    for (let i = 0; i < pairCount; i++) {
      pairs.push({ pos: 2 * i + 1, neg: 2 * i + 2 });
    }
  }
  const singleEnded: number[] = [];
  if (n % 2 === 1 && n >= 1) {
    singleEnded.push(n);
  }
  return {
    preset: preset === 'through' && pairCount >= 2 ? 'through' : 'adjacent',
    pairs,
    singleEnded,
  };
}

/** Validate that a MixedModeConfig covers every port 1..portCount exactly once with at least one pair. */
export function validateMixedModeConfig(config: MixedModeConfig, portCount: number): boolean {
  if (!Number.isInteger(portCount) || portCount < 2) return false;
  if (!config || !Array.isArray(config.pairs) || !Array.isArray(config.singleEnded)) return false;
  if (config.pairs.length === 0) return false;
  const seen = new Set<number>();
  for (const pair of config.pairs) {
    if (!Number.isInteger(pair.pos) || !Number.isInteger(pair.neg)) return false;
    if (pair.pos < 1 || pair.pos > portCount || pair.neg < 1 || pair.neg > portCount) return false;
    if (pair.pos === pair.neg) return false;
    if (seen.has(pair.pos) || seen.has(pair.neg)) return false;
    seen.add(pair.pos);
    seen.add(pair.neg);
  }
  for (const port of config.singleEnded) {
    if (!Number.isInteger(port) || port < 1 || port > portCount) return false;
    if (seen.has(port)) return false;
    seen.add(port);
  }
  return seen.size === portCount;
}

/** Detect whether a config matches the Adjacent or Through preset, or is Custom. */
export function detectMixedModePreset(
  pairs: readonly MixedModePair[],
  singleEnded: readonly number[],
  portCount: number,
): MixedModePreset {
  const matches = (target: MixedModeConfig): boolean =>
    target.pairs.length === pairs.length
    && target.singleEnded.length === singleEnded.length
    && target.pairs.every((p, i) => pairs[i]?.pos === p.pos && pairs[i]?.neg === p.neg)
    && target.singleEnded.every((p, i) => singleEnded[i] === p);
  if (matches(defaultMixedModeConfig(portCount, 'adjacent'))) return 'adjacent';
  if (portCount >= 4 && matches(defaultMixedModeConfig(portCount, 'through'))) return 'through';
  return 'custom';
}

/** Expand a MixedModeConfig into canonical mixed-mode port order: D1..DM, C1..CM, S.. */
export function mixedModePortsFromConfig(config: MixedModeConfig): MixedModePort[] {
  const ports: MixedModePort[] = [];
  config.pairs.forEach((pair, idx) => {
    ports.push({ kind: 'D', pos: pair.pos, neg: pair.neg, index: idx + 1 });
  });
  config.pairs.forEach((pair, idx) => {
    ports.push({ kind: 'C', pos: pair.pos, neg: pair.neg, index: idx + 1 });
  });
  for (const port of config.singleEnded) {
    ports.push({ kind: 'S', port, index: port });
  }
  return ports;
}

/** Short axis header label for a mixed-mode port (e.g. D1, C2, S5). */
export function mixedModePortLabel(port: MixedModePort): string {
  return `${port.kind}${port.index}`;
}

/** Touchstone 2.x [Mixed-Mode Order] token for a mixed-mode port (e.g. D1,2, C1,2, S5). */
export function mixedModePortTouchstoneToken(port: MixedModePort): string {
  return port.kind === 'S' ? `S${port.port}` : `${port.kind}${port.pos},${port.neg}`;
}

/** Standard RF parameter name for a mixed-mode cell (e.g. SDD21, SCD12, SDS15, S55). */
export function mixedModeCellLabel(rowPort: MixedModePort, colPort: MixedModePort): string {
  const sep = rowPort.index >= 10 || colPort.index >= 10 ? ',' : '';
  if (rowPort.kind === 'S' && colPort.kind === 'S') {
    return `S${rowPort.index}${sep}${colPort.index}`;
  }
  return `S${rowPort.kind}${colPort.kind}${rowPort.index}${sep}${colPort.index}`;
}

/** Compact cell label for dense grids (e.g. DD21, CD12, S55). */
export function mixedModeCellCompactLabel(rowPort: MixedModePort, colPort: MixedModePort): string {
  const sep = rowPort.index >= 10 || colPort.index >= 10 ? ',' : '';
  if (rowPort.kind === 'S' && colPort.kind === 'S') {
    return `S${rowPort.index}${sep}${colPort.index}`;
  }
  return `${rowPort.kind}${colPort.kind}${rowPort.index}${sep}${colPort.index}`;
}

/** True for diagonal reflection cells (SDDii, SCCii, Spp); false for mode-conversion or off-diagonal cells. */
export function isMixedModeReflectionCell(rowPort: MixedModePort, colPort: MixedModePort): boolean {
  return rowPort.kind === colPort.kind && rowPort.index === colPort.index;
}

/** Format a compact human-readable summary of port pairings (e.g. "(1,2)(3,4)" or "(1,2)(3,4) + S5"). */
export function formatMixedModePairsSummary(config: MixedModeConfig): string {
  const pairsText = config.pairs.map((p) => `(${p.pos},${p.neg})`).join('');
  if (!config.singleEnded.length) return pairsText;
  const seText = config.singleEnded.map((p) => `S${p}`).join(',');
  return pairsText ? `${pairsText} + ${seText}` : seText;
}

/** Format [Mixed-Mode Order] metadata string for the Info (C05) panel. */
export function formatMixedModeOrderMetadata(ports: readonly MixedModePort[]): string {
  return ports.map(mixedModePortTouchstoneToken).join(' ');
}

/**
 * Parse Touchstone 2.x [Mixed-Mode Order] tokens (e.g. ["D1,2", "D3,4", "C1,2", "C3,4", "S5"]).
 * Throws descriptive errors on malformed or incomplete definitions per Touchstone 2.1 spec.
 */
export function parseMixedModeOrderTokens(
  tokens: readonly string[],
  portCount: number,
  lineNum?: number,
): MixedModePort[] {
  const at = lineNum !== undefined ? ` (line ${lineNum})` : '';
  if (!Number.isInteger(portCount) || portCount < 1) {
    throw new Error(`Touchstone [Mixed-Mode Order] requires a valid port count${at}.`);
  }
  if (tokens.length !== portCount) {
    throw new Error(
      `Touchstone [Mixed-Mode Order] has ${tokens.length} descriptors, expected ${portCount}${at}.`,
    );
  }

  type RawDescriptor =
    | { readonly kind: 'D' | 'C'; readonly pos: number; readonly neg: number; readonly pairKey: string }
    | { readonly kind: 'S'; readonly port: number };

  const parsed: RawDescriptor[] = [];
  const diffPairs = new Map<string, number>();
  const seenTokens = new Set<string>();
  const diffPairKeys = new Set<string>();
  const commPairKeys = new Set<string>();
  const sePorts = new Set<number>();

  for (const raw of tokens) {
    const token = raw.trim();
    const dcMatch = /^([DC])(\d+),(\d+)$/i.exec(token);
    if (dcMatch) {
      const kind = (dcMatch[1] ?? '').toUpperCase() as 'D' | 'C';
      const pos = Number(dcMatch[2]);
      const neg = Number(dcMatch[3]);
      if (!Number.isInteger(pos) || !Number.isInteger(neg) || pos < 1 || pos > portCount || neg < 1 || neg > portCount || pos === neg) {
        throw new Error(`Invalid Touchstone [Mixed-Mode Order] port descriptor '${token}'${at}.`);
      }
      const canonical = `${kind}${pos},${neg}`;
      if (seenTokens.has(canonical)) {
        throw new Error(`Duplicate Touchstone [Mixed-Mode Order] descriptor '${token}'${at}.`);
      }
      seenTokens.add(canonical);
      const pairKey = `${pos},${neg}`;
      if (kind === 'D') {
        diffPairKeys.add(pairKey);
        if (!diffPairs.has(pairKey)) diffPairs.set(pairKey, diffPairs.size + 1);
      } else {
        commPairKeys.add(pairKey);
      }
      parsed.push({ kind, pos, neg, pairKey });
      continue;
    }

    const sMatch = /^S(\d+)$/i.exec(token);
    if (sMatch) {
      const port = Number(sMatch[1]);
      if (!Number.isInteger(port) || port < 1 || port > portCount) {
        throw new Error(`Invalid Touchstone [Mixed-Mode Order] single-ended descriptor '${token}'${at}.`);
      }
      const canonical = `S${port}`;
      if (seenTokens.has(canonical)) {
        throw new Error(`Duplicate Touchstone [Mixed-Mode Order] descriptor '${token}'${at}.`);
      }
      seenTokens.add(canonical);
      sePorts.add(port);
      parsed.push({ kind: 'S', port });
      continue;
    }

    throw new Error(`Invalid Touchstone [Mixed-Mode Order] token '${token}'${at}.`);
  }

  // Every D(p,n) must have a matching C(p,n) and vice-versa.
  for (const key of diffPairKeys) {
    if (!commPairKeys.has(key)) {
      throw new Error(`Touchstone [Mixed-Mode Order] differential pair D${key} is missing matching C${key}${at}.`);
    }
  }
  for (const key of commPairKeys) {
    if (!diffPairKeys.has(key)) {
      throw new Error(`Touchstone [Mixed-Mode Order] common-mode pair C${key} is missing matching D${key}${at}.`);
    }
  }

  // Every single-ended port 1..portCount must be covered exactly once.
  const covered = new Set<number>();
  for (const key of diffPairKeys) {
    const [pStr, nStr] = key.split(',');
    const pos = Number(pStr);
    const neg = Number(nStr);
    if (covered.has(pos) || covered.has(neg)) {
      throw new Error(`Touchstone [Mixed-Mode Order] reuses a single-ended port across multiple descriptors${at}.`);
    }
    covered.add(pos);
    covered.add(neg);
  }
  for (const port of sePorts) {
    if (covered.has(port)) {
      throw new Error(`Touchstone [Mixed-Mode Order] port S${port} overlaps with a differential/common pair${at}.`);
    }
    covered.add(port);
  }
  if (covered.size !== portCount) {
    throw new Error(`Touchstone [Mixed-Mode Order] must cover all ${portCount} single-ended ports${at}.`);
  }

  return parsed.map((desc): MixedModePort => {
    if (desc.kind === 'S') {
      return { kind: 'S', port: desc.port, index: desc.port };
    }
    const index = diffPairs.get(desc.pairKey) ?? 1;
    return { kind: desc.kind, pos: desc.pos, neg: desc.neg, index };
  });
}

/** Check whether a mixed-mode port list is complete and orthogonally invertible back to SE. */
export function canInvertMixedModeOrder(ports: readonly MixedModePort[]): boolean {
  const n = ports.length;
  if (n < 1) return false;
  const diffKeys = new Set<string>();
  const commKeys = new Set<string>();
  const covered = new Set<number>();
  for (const port of ports) {
    if (port.kind === 'D') {
      if (port.pos < 1 || port.pos > n || port.neg < 1 || port.neg > n || port.pos === port.neg) return false;
      const key = `${port.pos},${port.neg}`;
      if (diffKeys.has(key)) return false;
      diffKeys.add(key);
    } else if (port.kind === 'C') {
      if (port.pos < 1 || port.pos > n || port.neg < 1 || port.neg > n || port.pos === port.neg) return false;
      const key = `${port.pos},${port.neg}`;
      if (commKeys.has(key)) return false;
      commKeys.add(key);
    } else {
      if (port.port < 1 || port.port > n) return false;
      if (covered.has(port.port)) return false;
      covered.add(port.port);
    }
  }
  if (diffKeys.size !== commKeys.size) return false;
  for (const key of diffKeys) {
    if (!commKeys.has(key)) return false;
    const [pStr, nStr] = key.split(',');
    const pos = Number(pStr);
    const neg = Number(nStr);
    if (covered.has(pos) || covered.has(neg)) return false;
    covered.add(pos);
    covered.add(neg);
  }
  return covered.size === n;
}

/**
 * Exact Kurokawa power-wave S-parameter renormalization for real positive reference impedances:
 *   r_i = (Z'_i - Z_i) / (Z'_i + Z_i)
 *   A = diag(1 / sqrt(1 - r_i^2))
 *   S' = A^-1 * (S - R) * (I - R * S)^-1 * A
 */
export function renormalizeSMatrix(
  sMatrix: ComplexMatrix,
  fromOhms: readonly number[],
  toOhms: readonly number[],
): Complex[][] | null {
  const n = sMatrix.length;
  if (n === 0 || fromOhms.length !== n || toOhms.length !== n) return null;

  let unchanged = true;
  const r: number[] = [];
  const aDiag: number[] = [];
  for (let i = 0; i < n; i++) {
    const zOld = fromOhms[i] ?? 0;
    const zNew = toOhms[i] ?? 0;
    if (!Number.isFinite(zOld) || zOld <= 0 || !Number.isFinite(zNew) || zNew <= 0) return null;
    if (Math.abs(zOld - zNew) > 1e-12 * Math.max(zOld, zNew)) {
      unchanged = false;
    }
    const ri = (zNew - zOld) / (zNew + zOld);
    r.push(ri);
    aDiag.push(1 / Math.sqrt(Math.max(1e-30, 1 - ri * ri)));
  }

  if (unchanged) {
    return sMatrix.map((row) => row.map(cloneComplex));
  }

  const rMat = makeComplexMatrix(n);
  for (let i = 0; i < n; i++) {
    const row = rMat[i];
    if (row) row[i] = cx(r[i] ?? 0, 0);
  }

  const sMinusR = matrixSubtract(sMatrix, rMat);
  const rTimesS = matrixMultiply(rMat, sMatrix);
  const iMinusRS = matrixSubtract(matrixIdentity(n), rTimesS);
  const inv = matrixInverse(iMinusRS);
  if (!inv) return null;

  const core = matrixMultiply(sMinusR, inv);
  const out = makeComplexMatrix(n);
  for (let i = 0; i < n; i++) {
    const invAi = 1 / (aDiag[i] ?? 1);
    const outRow = out[i];
    const coreRow = core[i];
    if (!outRow || !coreRow) return null;
    for (let j = 0; j < n; j++) {
      const aj = aDiag[j] ?? 1;
      outRow[j] = scaleComplex(coreRow[j], invAi * aj);
    }
  }
  return out;
}

/** Build the real orthogonal N×N transformation matrix M (single-ended -> mixed-mode). */
export function buildMixedModeTransformMatrix(ports: readonly MixedModePort[]): number[][] {
  const n = ports.length;
  const m: number[][] = Array.from({ length: n }, () => Array.from({ length: n }, () => 0));
  for (let r = 0; r < n; r++) {
    const port = ports[r];
    const row = m[r];
    if (!port || !row) continue;
    if (port.kind === 'D') {
      row[port.pos - 1] = INV_SQRT2;
      row[port.neg - 1] = -INV_SQRT2;
    } else if (port.kind === 'C') {
      row[port.pos - 1] = INV_SQRT2;
      row[port.neg - 1] = INV_SQRT2;
    } else {
      row[port.port - 1] = 1;
    }
  }
  return m;
}

/** Compute per-port mixed-mode reference impedances from single-ended port reference impedances. */
export function computeMixedModeReferenceOhms(
  ports: readonly MixedModePort[],
  singleEndedOhms: readonly number[],
): number[] {
  return ports.map((port) => {
    if (port.kind === 'S') {
      return singleEndedOhms[port.port - 1] ?? singleEndedOhms[0] ?? 50;
    }
    const zp = singleEndedOhms[port.pos - 1] ?? singleEndedOhms[0] ?? 50;
    const zn = singleEndedOhms[port.neg - 1] ?? singleEndedOhms[0] ?? 50;
    return port.kind === 'D' ? zp + zn : (zp + zn) / 4;
  });
}

/** Recover single-ended per-port reference impedances from a native mixed-mode file's referenceOhms. */
export function computeSingleEndedReferenceOhmsFromMixedMode(
  ports: readonly MixedModePort[],
  mmOhms: readonly number[],
): number[] {
  const n = ports.length;
  const out = Array.from({ length: n }, () => mmOhms[0] ?? 50);
  for (let i = 0; i < n; i++) {
    const port = ports[i];
    const z = mmOhms[i] ?? mmOhms[0] ?? 50;
    if (!port) continue;
    if (port.kind === 'D') {
      out[port.pos - 1] = z / 2;
      out[port.neg - 1] = z / 2;
    } else if (port.kind === 'S') {
      out[port.port - 1] = z;
    }
  }
  return out;
}

/** Multiply real matrix A (N×N) by complex matrix B (N×N) by real matrix C^T (N×N): A * B * C^T. */
function sandwichRealComplexRealTranspose(
  a: readonly (readonly number[])[],
  b: ComplexMatrix,
  c: readonly (readonly number[])[],
): Complex[][] {
  const n = b.length;
  // temp = A * B
  const temp = makeComplexMatrix(n);
  for (let i = 0; i < n; i++) {
    const aRow = a[i];
    const tRow = temp[i];
    if (!aRow || !tRow) continue;
    for (let k = 0; k < n; k++) {
      const aik = aRow[k] ?? 0;
      if (aik === 0) continue;
      const bRow = b[k];
      if (!bRow) continue;
      for (let j = 0; j < n; j++) {
        const bkj = bRow[j];
        if (!bkj) continue;
        tRow[j] = add(tRow[j] ?? null, scaleComplex(bkj, aik));
      }
    }
  }
  // out = temp * C^T  => out[i][j] = sum_k temp[i][k] * c[j][k]
  const out = makeComplexMatrix(n);
  for (let i = 0; i < n; i++) {
    const tRow = temp[i];
    const oRow = out[i];
    if (!tRow || !oRow) continue;
    for (let j = 0; j < n; j++) {
      const cRow = c[j];
      if (!cRow) continue;
      let sum = cx(0, 0);
      for (let k = 0; k < n; k++) {
        const cjk = cRow[k] ?? 0;
        if (cjk === 0) continue;
        sum = add(sum, mul(tRow[k] ?? null, cx(cjk, 0)));
      }
      oRow[j] = sum;
    }
  }
  return out;
}

/**
 * Convert a single-ended S-matrix to mixed-mode S-matrix using the specified mixed-mode ports.
 * When a differential pair has unequal port impedances Zp != Zn, both ports are first renormalized
 * to their mean (Zp + Zn)/2 via exact Kurokawa power-wave renormalization before applying M * S * M^T.
 */
export function convertSingleEndedToMixedModeMatrix(
  sMatrix: ComplexMatrix,
  ports: readonly MixedModePort[],
  singleEndedOhms: readonly number[],
): Complex[][] | null {
  const n = sMatrix.length;
  if (n === 0 || ports.length !== n) return null;

  const targetOhms = singleEndedOhms.slice();
  for (const port of ports) {
    if (port.kind === 'D') {
      const zp = singleEndedOhms[port.pos - 1] ?? 50;
      const zn = singleEndedOhms[port.neg - 1] ?? 50;
      if (Math.abs(zp - zn) > 1e-12 * Math.max(zp, zn)) {
        const zMean = (zp + zn) / 2;
        targetOhms[port.pos - 1] = zMean;
        targetOhms[port.neg - 1] = zMean;
      }
    }
  }

  const normalized = renormalizeSMatrix(sMatrix, singleEndedOhms, targetOhms);
  if (!normalized) return null;

  const m = buildMixedModeTransformMatrix(ports);
  return sandwichRealComplexRealTranspose(m, normalized, m);
}

/**
 * Convert a native mixed-mode S-matrix back to single-ended S-matrix: S_se = M^T * S_mm * M.
 */
export function convertMixedModeToSingleEndedMatrix(
  mmMatrix: ComplexMatrix,
  ports: readonly MixedModePort[],
): Complex[][] | null {
  const n = mmMatrix.length;
  if (n === 0 || ports.length !== n || !canInvertMixedModeOrder(ports)) return null;
  const m = buildMixedModeTransformMatrix(ports);
  // Transpose M so we can compute M^T * S_mm * (M^T)^T = M^T * S_mm * M.
  const mT: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => m[j]?.[i] ?? 0),
  );
  return sandwichRealComplexRealTranspose(mT, mmMatrix, mT);
}
