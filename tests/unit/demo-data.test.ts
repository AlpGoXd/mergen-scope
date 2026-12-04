import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseMeasurementFile } from "../../src/domain/parsers/parse-file.ts";

const DEMO_ASSETS_DIR = resolve("demo-assets");
const BUDGET_BYTES = 700 * 1024;

const EXPECTED_FILES = [
  "vna/cascaded chain.s2p",
  "s-matrix/hybrid_coupler.s4p",
  "spectrum/demo_cascade_ip3_-15dBm.DAT",
  "scope/scope_1khz_sine_100ksps.csv",
  "antenna/antenna_horn.s1p",
  "antenna/antenna-far-field-azimuth.csv",
] as const;

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

describe("demo data assets (SPEC 3)", () => {
  it("parses every demo data file with the app's own parsers", () => {
    for (const rel of EXPECTED_FILES) {
      const fullPath = join(DEMO_ASSETS_DIR, rel);
      const text = readFileSync(fullPath, "utf8");
      const fileName = rel.split("/").pop() ?? rel;
      const parsed = parseMeasurementFile(text, fileName);

      const sampleCount =
        parsed.traces[0]?.data.length ??
        parsed.touchstoneNetwork?.samples.length ??
        0;
      expect(sampleCount, `${rel} should parse with samples`).toBeGreaterThan(0);
    }
  });

  it("hybrid_coupler.s4p meets the 90-degree 4-port hybrid coupler spec", () => {
    const fullPath = join(DEMO_ASSETS_DIR, "s-matrix/hybrid_coupler.s4p");
    const text = readFileSync(fullPath, "utf8");
    const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
    expect(firstLine.startsWith("!")).toBe(true);
    expect(firstLine).toContain("scripts/make-demo-data.mjs");

    const parsed = parseMeasurementFile(text, "hybrid_coupler.s4p");
    const network = parsed.touchstoneNetwork;
    expect(network).toBeDefined();
    expect(network?.portCount).toBe(4);
    expect(network?.samples.length).toBe(401);

    const samples = network?.samples ?? [];
    const first = samples[0];
    const mid = samples[200];
    const last = samples[400];
    expect(first?.freq).toBeCloseTo(1e9, -4);
    expect(mid?.freq).toBeCloseTo(2e9, -4);
    expect(last?.freq).toBeCloseTo(3e9, -4);

    // Check reciprocity and S-parameter magnitudes/phases across the band
    const magDb = (c: { re: number; im: number }) => 20 * Math.log10(Math.hypot(c.re, c.im));
    const phaseDeg = (c: { re: number; im: number }) => (Math.atan2(c.im, c.re) * 180) / Math.PI;
    const wrapDeg = (a: number) => (((a + 180) % 360) + 360) % 360 - 180;

    for (const sample of samples) {
      const m = sample.sMatrix;
      for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
          const sij = m[i]?.[j];
          const sji = m[j]?.[i];
          expect(sij).toBeDefined();
          expect(sji).toBeDefined();
          if (sij && sji) {
            expect(sij.re).toBeCloseTo(sji.re, 6);
            expect(sij.im).toBeCloseTo(sji.im, 6);
          }
        }
      }
    }

    // Center-frequency (2 GHz) checks
    const midMatrix = mid?.sMatrix;
    expect(midMatrix).toBeDefined();
    if (midMatrix) {
      const cell = (r: number, c: number) => {
        const val = midMatrix[r]?.[c];
        if (!val) throw new Error(`Missing S${r + 1}${c + 1}`);
        return val;
      };
      // Reflections around -22 to -28 dB
      for (let p = 0; p < 4; p++) {
        const refl = magDb(cell(p, p));
        expect(refl).toBeGreaterThan(-30);
        expect(refl).toBeLessThan(-21);
      }
      // Through (S21) ~ -3.1 dB, Coupled (S31) ~ -3.3 dB
      const s21 = cell(1, 0);
      const s31 = cell(2, 0);
      expect(magDb(s21)).toBeCloseTo(-3.1, 0);
      expect(magDb(s31)).toBeCloseTo(-3.3, 0);
      // 90 degrees between through and coupled
      const phaseDiff = Math.abs(wrapDeg(phaseDeg(s21) - phaseDeg(s31)));
      expect(phaseDiff).toBeCloseTo(90, 0);
      // Isolation (S41, S32) ~ -30 dB
      expect(magDb(cell(3, 0))).toBeLessThan(-27);
      expect(magDb(cell(3, 0))).toBeGreaterThan(-35);
      expect(magDb(cell(2, 1))).toBeLessThan(-27);
      expect(magDb(cell(2, 1))).toBeGreaterThan(-35);
    }
  });

  it("scripts/make-demo-data.mjs is deterministic and matches the checked-in file", async () => {
    const mod = (await import("../../scripts/make-demo-data.mjs")) as {
      generateHybridCouplerS4p: () => string;
    };
    const run1 = mod.generateHybridCouplerS4p();
    const run2 = mod.generateHybridCouplerS4p();
    expect(run1).toBe(run2);

    // Also verify running the script as a CLI process produces identical bytes
    const committed = readFileSync(join(DEMO_ASSETS_DIR, "s-matrix/hybrid_coupler.s4p"), "utf8");
    expect(committed).toBe(run1);

    // Confirm script executes cleanly via node
    const tempDir = mkdtempSync(join(tmpdir(), "mergen-demo-data-"));
    try {
      const out = execFileSync(process.execPath, [resolve("scripts/make-demo-data.mjs")], {
        encoding: "utf8",
      });
      expect(out).toContain("hybrid_coupler.s4p");
      const after = readFileSync(join(DEMO_ASSETS_DIR, "s-matrix/hybrid_coupler.s4p"), "utf8");
      expect(after).toBe(committed);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("keeps total demo data size within the 700 KB budget", () => {
    const files = collectFiles(DEMO_ASSETS_DIR);
    expect(files.length).toBe(EXPECTED_FILES.length);
    const totalBytes = files.reduce((sum, file) => sum + statSync(file).size, 0);
    expect(totalBytes).toBeLessThanOrEqual(BUDGET_BYTES);
  });
});
