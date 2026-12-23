import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  buildSpectreParsedFile,
  detectSpectreFormat,
  inspectSingleSpectreFile,
  inspectSpectreFile,
  inspectSpectreFileLazy,
  inspectSpectreFolder,
  LTSPICE_UNSUPPORTED_REASON,
  PSFXL_UNSUPPORTED_REASON,
  readSpectreSignals,
  SPECTRE_DB_FLOOR,
  UNSUPPORTED_SWEEP_REASON,
} from "../../src/domain/parsers/spectre/index.ts";
import type { SpectreFolderFile } from "../../src/domain/parsers/spectre/index.ts";
import { prepareOpenInput } from "../../src/domain/prepare-open-input.ts";

const FIXTURES_ROOT = resolve("tests/fixtures/spectre");

function readBuffer(relPath: string): ArrayBuffer {
  const buf = readFileSync(join(FIXTURES_ROOT, relPath));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

function makeNodeFolderFile(absPath: string, relativePath: string, name: string): SpectreFolderFile {
  const size = statSync(absPath).size;
  return {
    name,
    relativePath,
    size,
    readHead: async (maxBytes: number) => {
      const buf = readFileSync(absPath);
      const len = Math.min(buf.byteLength, maxBytes);
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + len);
    },
    readAll: async () => {
      const buf = readFileSync(absPath);
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    },
  };
}

function loadFixtureFolder(relDir: string): SpectreFolderFile[] {
  const fullDir = join(FIXTURES_ROOT, relDir);
  const out: SpectreFolderFile[] = [];
  for (const name of readdirSync(fullDir)) {
    const abs = join(fullDir, name);
    if (statSync(abs).isFile()) {
      out.push(makeNodeFolderFile(abs, name, name));
    }
  }
  return out;
}

function makeMemoryFile(name: string, data: ArrayBuffer | string, relativePath = name): SpectreFolderFile {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return {
    name,
    relativePath,
    size: ab.byteLength,
    readHead: async (maxBytes: number) => ab.slice(0, Math.min(ab.byteLength, maxBytes)),
    readAll: async () => ab,
  };
}

// ---------------------------------------------------------------------------
// Synthetic psfbin builder for float32, complex float32, arrays, structs, hostile cases
// ---------------------------------------------------------------------------

class BinWriter {
  private chunks: Uint8Array[] = [];
  private len = 0;

  public offset(): number {
    return this.len;
  }

  public u32(v: number): void {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v >>> 0, false);
    this.chunks.push(b);
    this.len += 4;
  }

  public i32(v: number): void {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setInt32(0, v | 0, false);
    this.chunks.push(b);
    this.len += 4;
  }

  public f32(v: number): void {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setFloat32(0, v, false);
    this.chunks.push(b);
    this.len += 4;
  }

  public f64(v: number): void {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setFloat64(0, v, false);
    this.chunks.push(b);
    this.len += 8;
  }

  public str(s: string): void {
    const raw = new TextEncoder().encode(s);
    const padded = (raw.byteLength + 3) & ~3;
    this.u32(raw.byteLength);
    const b = new Uint8Array(padded);
    b.set(raw);
    this.chunks.push(b);
    this.len += padded;
  }

  public raw(b: Uint8Array): void {
    this.chunks.push(b);
    this.len += b.byteLength;
  }

  public propStr(k: string, v: string): void {
    this.u32(0x21);
    this.str(k);
    this.str(v);
  }

  public propInt(k: string, v: number): void {
    this.u32(0x22);
    this.str(k);
    this.i32(v);
  }

  public toArrayBuffer(): ArrayBuffer {
    const out = new Uint8Array(this.len);
    let pos = 0;
    for (const c of this.chunks) {
      out.set(c, pos);
      pos += c.byteLength;
    }
    return out.buffer;
  }
}

function buildPsfBinFile(sections: {
  headerCode: number;
  headerBody: (w: BinWriter) => void;
  typesBody: (w: BinWriter) => void;
  sweepsBody: (w: BinWriter) => void;
  tracesBody: (w: BinWriter) => void;
  valuesBody: (w: BinWriter) => void;
}): ArrayBuffer {
  const buildBody = (fn: (w: BinWriter) => void): Uint8Array => {
    const w = new BinWriter();
    fn(w);
    return new Uint8Array(w.toArrayBuffer());
  };
  const b0 = buildBody(sections.headerBody);
  const b1 = buildBody(sections.typesBody);
  const b2 = buildBody(sections.sweepsBody);
  const b3 = buildBody(sections.tracesBody);
  const b4 = buildBody(sections.valuesBody);

  // Each section: 4 (code) + 8 (0x15 fwd) + body. Forward link points to nextSectionStart + 4.
  const s0Start = 0;
  const s1Start = s0Start + 12 + b0.byteLength;
  const s2Start = s1Start + 12 + b1.byteLength;
  const s3Start = s2Start + 12 + b2.byteLength;
  const s4Start = s3Start + 12 + b3.byteLength;
  const endStart = s4Start + 12 + b4.byteLength;

  const w = new BinWriter();
  w.u32(sections.headerCode); w.u32(0x15); w.u32(s1Start + 4); w.raw(b0);
  w.u32(1); w.u32(0x15); w.u32(s2Start + 4); w.raw(b1);
  w.u32(2); w.u32(0x15); w.u32(s3Start + 4); w.raw(b2);
  w.u32(3); w.u32(0x15); w.u32(s4Start + 4); w.raw(b3);
  w.u32(4); w.u32(0x15); w.u32(endStart + 4); w.raw(b4);
  return w.toArrayBuffer();
}

// ---------------------------------------------------------------------------
// Synthetic Nutmeg builder
// ---------------------------------------------------------------------------

interface NutmegPlotSpec {
  readonly title?: string;
  readonly plotname: string;
  readonly flags: string;
  readonly variables: readonly { readonly name: string; readonly type: string }[];
  readonly mode: "binary" | "values";
  readonly littleEndian?: boolean;
  readonly omitNewlineBeforeVariables?: boolean;
  readonly command?: string;
  /** Rows: for real, number[]; for complex, [re, im][]. */
  readonly rows: readonly (readonly (number | readonly [number, number])[])[];
}

function buildNutmegBuffer(plots: readonly NutmegPlotSpec[]): ArrayBuffer {
  const parts: Uint8Array[] = [];
  const enc = new TextEncoder();

  for (const p of plots) {
    const complex = p.flags.toLowerCase().includes("complex");
    const lines: string[] = [
      `Title: ${p.title ?? "Test circuit"}`,
      `Date: Mon Dec 21 00:00:00 2026`,
      `Plotname: ${p.plotname}`,
    ];
    if (p.command) lines.push(`Command: ${p.command}`);
    lines.push(`Flags: ${p.flags}`);
    lines.push(`No. Variables: ${p.variables.length}`);
    if (p.omitNewlineBeforeVariables) {
      lines.push(`No. Points: ${p.rows.length}Variables:`);
    } else {
      lines.push(`No. Points: ${p.rows.length}`);
      lines.push(`Variables:`);
    }
    for (let i = 0; i < p.variables.length; i++) {
      const v = p.variables[i];
      if (v) lines.push(`\t${i}\t${v.name}\t${v.type}`);
    }
    lines.push(p.mode === "binary" ? "Binary:" : "Values:");
    parts.push(enc.encode(lines.join("\n") + "\n"));

    if (p.mode === "binary") {
      const le = p.littleEndian ?? false;
      const valBytes = complex ? 16 : 8;
      const payload = new ArrayBuffer(p.rows.length * p.variables.length * valBytes);
      const dv = new DataView(payload);
      let off = 0;
      for (const row of p.rows) {
        for (const cell of row) {
          if (complex) {
            const pair = Array.isArray(cell) ? cell : [cell, 0];
            dv.setFloat64(off, pair[0] as number, le);
            dv.setFloat64(off + 8, pair[1] as number, le);
            off += 16;
          } else {
            dv.setFloat64(off, cell as number, le);
            off += 8;
          }
        }
      }
      parts.push(new Uint8Array(payload));
    } else {
      const valLines: string[] = [];
      for (let r = 0; r < p.rows.length; r++) {
        const row = p.rows[r] ?? [];
        for (let c = 0; c < row.length; c++) {
          const cell = row[c];
          const formatted = complex
            ? `${(cell as readonly [number, number])[0]},${(cell as readonly [number, number])[1]}`
            : String(cell);
          valLines.push(c === 0 ? ` ${r}\t${formatted}` : `\t${formatted}`);
        }
      }
      parts.push(enc.encode(valLines.join("\n") + "\n"));
    }
  }

  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  return out.buffer;
}

// ---------------------------------------------------------------------------
// 1. Binary vs ASCII twin comparison across all comparable fixtures
// ---------------------------------------------------------------------------

function expectClose(actual: number, expected: number, relTol: number, absTol = 1e-12): void {
  const diff = Math.abs(actual - expected);
  const limit = Math.max(absTol, Math.abs(expected) * relTol);
  expect(diff).toBeLessThanOrEqual(limit);
}

describe("Spectre PSF binary vs ASCII twin fixtures", () => {
  const comparablePairs: readonly {
    readonly name: string;
    readonly binPath: string;
    readonly ascPath: string;
    readonly relTol: number;
    readonly expectedOpenable: boolean;
  }[] = [
    { name: "rc-filter/myac.ac", binPath: "rc-filter/binary/myac.ac", ascPath: "rc-filter/ascii/myac.ac", relTol: 1e-12, expectedOpenable: true },
    { name: "rc-filter/mydc.dc", binPath: "rc-filter/binary/mydc.dc", ascPath: "rc-filter/ascii/mydc.dc", relTol: 1e-12, expectedOpenable: false },
    { name: "rc-filter/mysweep-000_ac1.ac", binPath: "rc-filter/binary/mysweep-000_ac1.ac", ascPath: "rc-filter/ascii/mysweep-000_ac1.ac", relTol: 1e-12, expectedOpenable: true },
    { name: "rc-filter/mysweep-001_ac1.ac", binPath: "rc-filter/binary/mysweep-001_ac1.ac", ascPath: "rc-filter/ascii/mysweep-001_ac1.ac", relTol: 1e-12, expectedOpenable: true },
    { name: "rc-filter/mysweep-002_ac1.ac", binPath: "rc-filter/binary/mysweep-002_ac1.ac", ascPath: "rc-filter/ascii/mysweep-002_ac1.ac", relTol: 1e-12, expectedOpenable: true },
    { name: "rc-filter/tran1.tran.tran", binPath: "rc-filter/binary/tran1.tran.tran", ascPath: "rc-filter/ascii/tran1.tran.tran", relTol: 1e-12, expectedOpenable: true },
    { name: "rc-ladder/swp_t-001_swp_r-001_ac1.ac", binPath: "rc-ladder/binary/swp_t-001_swp_r-001_ac1.ac", ascPath: "rc-ladder/ascii/swp_t-001_swp_r-001_ac1.ac", relTol: 1e-12, expectedOpenable: true },
    { name: "rc-ladder/swp_t-001_swp_r-001_tran1.tran.tran", binPath: "rc-ladder/binary/swp_t-001_swp_r-001_tran1.tran.tran", ascPath: "rc-ladder/ascii/swp_t-001_swp_r-001_tran1.tran.tran", relTol: 1e-12, expectedOpenable: true },
    { name: "pycircuit/pnoise0.pnoise", binPath: "pycircuit/binary/pnoise0.pnoise", ascPath: "pycircuit/ascii/pnoise0.pnoise", relTol: 1e-4, expectedOpenable: true },
    { name: "pycircuit/pss0.fd.pss", binPath: "pycircuit/binary/pss0.fd.pss", ascPath: "pycircuit/ascii/pss0.fd.pss", relTol: 1e-4, expectedOpenable: true },
    { name: "pycircuit/pss0.td.pss", binPath: "pycircuit/binary/pss0.td.pss", ascPath: "pycircuit/ascii/pss0.td.pss", relTol: 1e-4, expectedOpenable: true },
  ];

  for (const pair of comparablePairs) {
    it(`matches binary and ASCII twin for ${pair.name}`, () => {
      const binBuf = readBuffer(pair.binPath);
      const ascBuf = readBuffer(pair.ascPath);

      const binInsp = inspectSpectreFile(binBuf);
      const ascInsp = inspectSpectreFile(ascBuf);
      expect(binInsp.ok).toBe(true);
      expect(ascInsp.ok).toBe(true);
      if (!binInsp.ok || !ascInsp.ok) return;

      const binInfo = binInsp.analyses[0];
      const ascInfo = ascInsp.analyses[0];
      expect(binInfo).toBeDefined();
      expect(ascInfo).toBeDefined();
      if (!binInfo || !ascInfo) return;

      expect(binInfo.openable).toBe(pair.expectedOpenable);
      expect(ascInfo.openable).toBe(pair.expectedOpenable);
      if (!pair.expectedOpenable) {
        expect(binInfo.disabledReason).toBe(UNSUPPORTED_SWEEP_REASON);
        expect(ascInfo.disabledReason).toBe(UNSUPPORTED_SWEEP_REASON);
      }

      const binSupported = binInfo.signals.filter((s) => s.supported);
      const ascSupported = ascInfo.signals.filter((s) => s.supported);
      expect(binSupported.map((s) => s.name)).toEqual(ascSupported.map((s) => s.name));
      expect(binSupported.map((s) => s.unit)).toEqual(ascSupported.map((s) => s.unit));
      expect(binSupported.map((s) => s.complex)).toEqual(ascSupported.map((s) => s.complex));

      const names = binSupported.map((s) => s.name);
      const binRead = readSpectreSignals(binBuf, binInfo, names);
      const ascRead = readSpectreSignals(ascBuf, ascInfo, names);
      expect(binRead.ok).toBe(true);
      expect(ascRead.ok).toBe(true);
      if (!binRead.ok || !ascRead.ok) return;

      expect(binRead.x.length).toBe(ascRead.x.length);
      expect(binRead.x.length).toBeGreaterThan(0);

      for (let i = 0; i < binRead.x.length; i++) {
        expectClose(binRead.x[i] ?? NaN, ascRead.x[i] ?? NaN, pair.relTol);
      }

      expect(binRead.signals.length).toBe(ascRead.signals.length);
      for (let s = 0; s < binRead.signals.length; s++) {
        const bs = binRead.signals[s];
        const as = ascRead.signals[s];
        expect(bs?.name).toBe(as?.name);
        expect(bs?.complex).toBe(as?.complex);
        if (!bs || !as) continue;
        if (bs.complex && as.complex) {
          for (let i = 0; i < binRead.x.length; i++) {
            expectClose(bs.re[i] ?? NaN, as.re[i] ?? NaN, pair.relTol, 1e-11);
            expectClose(bs.im[i] ?? NaN, as.im[i] ?? NaN, pair.relTol, 1e-11);
          }
        } else if (!bs.complex && !as.complex) {
          for (let i = 0; i < binRead.x.length; i++) {
            expectClose(bs.values[i] ?? NaN, as.values[i] ?? NaN, pair.relTol, 1e-11);
          }
        }
      }
    });
  }

  it("decodes Spectre 25.1 rc-ladder transient even with end table completely stripped", () => {
    const full = readBuffer("rc-ladder/binary/swp_t-001_swp_r-001_tran1.tran.tran");
    // In rc-ladder, section 4 ends at 270336 (before the 0xF end table and trailing buffer).
    const stripped = full.slice(0, 270336);
    const insp = inspectSpectreFile(stripped);
    expect(insp.ok).toBe(true);
    if (!insp.ok) return;
    const info = insp.analyses[0];
    expect(info?.openable).toBe(true);
    expect(info?.pointCount).toBe(2085);
    if (!info) return;
    const decoded = readSpectreSignals(stripped, info, ["in", "n10", "V1:p"]);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.x.length).toBe(2085);
    expect(decoded.truncated).toBe(false);
    expectClose(decoded.x[2084] ?? 0, 2e-7, 1e-12);
  });
});

// ---------------------------------------------------------------------------
// 2. Folder & parametric logFile handling
// ---------------------------------------------------------------------------

describe("Spectre results folders and parametric logFile", () => {
  it("lists parametric, nested sweep, Monte Carlo, and disabled analyses from rc-filter/binary/logFile", async () => {
    const files = loadFixtureFolder("rc-filter/binary");
    const res = await inspectSpectreFolder(files, "rc-filter");
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const myac = res.entries.find((e) => e.displayName === "myac");
    expect(myac?.openable).toBe(true);
    expect(myac?.analysisType).toBe("ac");
    expect(myac?.openFileName).toBe("rc-filter/myac");

    const paramAc = res.entries.find((e) => e.displayName === "ac1 · R1:r = 1000");
    expect(paramAc?.openable).toBe(true);
    expect(paramAc?.sweptParams).toEqual([{ name: "R1:r", value: "1000" }]);

    const nestedAc = res.entries.find((e) => e.displayName === "ac2 · R1:r = 2000, C1:c = 0.000003" || e.displayName === "ac2 · R1:r = 2000, C1:c = 3e-6");
    expect(nestedAc?.openable).toBe(true);
    expect(nestedAc?.sweptParams.length).toBe(2);

    const mcTran = res.entries.find((e) => e.displayName === "tran1 · iteration = 2");
    expect(mcTran?.openable).toBe(true);

    // DC, OP, and Info are listed disabled with the clear reason.
    const mydc = res.entries.find((e) => e.displayName === "mydc");
    expect(mydc?.openable).toBe(false);
    expect(mydc?.disabledReason).toBe(UNSUPPORTED_SWEEP_REASON);

    const myop = res.entries.find((e) => e.displayName === "myop");
    expect(myop?.openable).toBe(false);
    expect(myop?.disabledReason).toBe(UNSUPPORTED_SWEEP_REASON);

    const myinfo = res.entries.find((e) => e.displayName === "myinfo_all");
    expect(myinfo?.openable).toBe(false);
    expect(myinfo?.disabledReason).toBe(UNSUPPORTED_SWEEP_REASON);
  });

  it("ignores logFile paths that try to escape the folder", async () => {
    const evilLog = [
      "HEADER",
      '"PSFversion" "1.00"',
      "TYPE",
      '"analysisInst" STRUCT(',
      '"analysisType" STRING *',
      '"dataFile" STRING *',
      '"format" STRING *',
      '"parent" STRING *',
      '"sweepVariable" ARRAY ( * ) STRING *',
      '"description" STRING *',
      ")",
      "VALUE",
      '"escape-ac" "analysisInst" (',
      '"ac"',
      '"../secret.ac"',
      '"PSF"',
      '""',
      '("freq")',
      '"Escape attempt"',
      ")",
      '"abs-ac" "analysisInst" (',
      '"ac"',
      '"/etc/passwd"',
      '"PSF"',
      '""',
      '("freq")',
      '"Absolute path"',
      ")",
      '"good-ac" "analysisInst" (',
      '"ac"',
      '"myac.ac"',
      '"PSF"',
      '""',
      '("freq")',
      '"Good AC"',
      ")",
      "END",
    ].join("\n");

    const files = [
      makeMemoryFile("logFile", evilLog),
      makeMemoryFile("myac.ac", readBuffer("rc-filter/binary/myac.ac")),
    ];
    const res = await inspectSpectreFolder(files, "safe-folder");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.entries.map((e) => e.displayName)).toEqual(["good"]);
  });

  it("lists recognized files when a folder has no logFile (pycircuit/binary)", async () => {
    const files = loadFixtureFolder("pycircuit/binary");
    const res = await inspectSpectreFolder(files, "pycircuit");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.entries.length).toBe(3);
    expect(res.entries.every((e) => e.openable)).toBe(true);
  });

  it("detects and disables PSFXL stub and companion files in rc-filter/psfxl", async () => {
    // Single stub file with 0x24 index chunks
    const stubBuf = readBuffer("rc-filter/psfxl/mytran.tran.tran");
    const stubInsp = inspectSpectreFile(stubBuf, "mytran.tran.tran");
    expect(stubInsp.ok).toBe(true);
    if (stubInsp.ok) {
      expect(stubInsp.format).toBe("psfxl");
      expect(stubInsp.analyses[0]?.openable).toBe(false);
      expect(stubInsp.analyses[0]?.disabledReason).toBe(PSFXL_UNSUPPORTED_REASON);
    }

    // Standalone .psfxl data file
    const dataBuf = readBuffer("rc-filter/psfxl/mytran.tran.tran.psfxl");
    expect(detectSpectreFormat(new Uint8Array(dataBuf.slice(0, 64)))).toBe("psfxl");
    const dataInsp = inspectSpectreFile(dataBuf, "mytran.tran.tran.psfxl");
    expect(dataInsp.ok).toBe(true);
    if (dataInsp.ok) {
      expect(dataInsp.analyses[0]?.openable).toBe(false);
      expect(dataInsp.analyses[0]?.disabledReason).toBe(PSFXL_UNSUPPORTED_REASON);
    }

    // Folder mode
    const folderFiles = loadFixtureFolder("rc-filter/psfxl");
    const folderRes = await inspectSpectreFolder(folderFiles, "psfxl");
    expect(folderRes.ok).toBe(true);
    if (folderRes.ok) {
      expect(folderRes.entries.length).toBe(1);
      expect(folderRes.entries[0]?.openable).toBe(false);
      expect(folderRes.entries[0]?.disabledReason).toBe(PSFXL_UNSUPPORTED_REASON);
    }
  });
});

// ---------------------------------------------------------------------------
// 3. Synthetic psfbin: float32, complex float32, arrays, structs, groups
// ---------------------------------------------------------------------------

describe("PSF binary float32, complex float32, arrays, and structs", () => {
  it("decodes float32, complex float32, and skips array + struct signals while preserving later trace offsets", () => {
    const buf = buildPsfBinFile({
      headerCode: 0x200,
      headerBody: (w) => {
        w.propStr("PSFversion", "1.1");
        w.propStr("simulator", "spectre");
        w.propStr("analysis type", "ac");
        w.propStr("analysis name", "f32_test");
        w.propInt("PSF sweep points", 3);
      },
      typesBody: (w) => {
        // Type 1: sweep float64
        w.u32(0x10); w.u32(1); w.str("sweep"); w.u32(0); w.u32(11);
        // Type 2: real float32 (code 9)
        w.u32(0x10); w.u32(2); w.str("Vf32"); w.u32(0); w.u32(9); w.propStr("units", "V");
        // Type 3: complex float32 (code 10)
        w.u32(0x10); w.u32(3); w.str("Cf32"); w.u32(0); w.u32(10); w.propStr("units", "V");
        // Type 4: array of 3 float64 (ndims=1, dim=3, code=11) -> 24 bytes
        w.u32(0x10); w.u32(4); w.str("Arr3"); w.u32(1); w.u32(3); w.u32(11);
        // Type 5: struct with 2 float32 members -> 8 bytes
        w.u32(0x10); w.u32(5); w.str("PairStruct"); w.u32(0); w.u32(16);
        w.u32(0x10); w.u32(51); w.str("a"); w.u32(0); w.u32(9);
        w.u32(0x10); w.u32(52); w.str("b"); w.u32(0); w.u32(9);
        w.u32(0x12);
      },
      sweepsBody: (w) => {
        w.u32(0x10); w.u32(100); w.str("freq"); w.u32(1); w.propStr("units", "Hz");
      },
      tracesBody: (w) => {
        w.u32(0x10); w.u32(201); w.str("arr_sig"); w.u32(4);
        w.u32(0x10); w.u32(202); w.str("struct_sig"); w.u32(5);
        w.u32(0x10); w.u32(203); w.str("real_f32"); w.u32(2);
        w.u32(0x10); w.u32(204); w.str("cplx_f32"); w.u32(3);
      },
      valuesBody: (w) => {
        const freqs = [100, 1000, 10000];
        for (let i = 0; i < freqs.length; i++) {
          w.u32(0x10); w.u32(100); w.f64(freqs[i] ?? 0);
          // arr_sig: 3 f64
          w.u32(0x10); w.u32(201); w.f64(1); w.f64(2); w.f64(3);
          // struct_sig: 2 f32
          w.u32(0x10); w.u32(202); w.f32(4); w.f32(5);
          // real_f32
          w.u32(0x10); w.u32(203); w.f32(1.25 + i);
          // cplx_f32
          w.u32(0x10); w.u32(204); w.f32(0.5 * (i + 1)); w.f32(-0.25 * (i + 1));
        }
      },
    });

    const insp = inspectSpectreFile(buf);
    expect(insp.ok).toBe(true);
    if (!insp.ok) return;
    const info = insp.analyses[0];
    expect(info?.openable).toBe(true);
    expect(info?.signals.find((s) => s.name === "arr_sig")?.supported).toBe(false);
    expect(info?.signals.find((s) => s.name === "struct_sig")?.supported).toBe(false);
    expect(info?.signals.find((s) => s.name === "real_f32")?.supported).toBe(true);
    expect(info?.signals.find((s) => s.name === "cplx_f32")?.complex).toBe(true);

    if (!info) return;
    const read = readSpectreSignals(buf, info, ["real_f32", "cplx_f32"]);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(Array.from(read.x)).toEqual([100, 1000, 10000]);
    const rSig = read.signals[0];
    const cSig = read.signals[1];
    expect(rSig && !rSig.complex && Array.from(rSig.values)).toEqual([1.25, 2.25, 3.25]);
    expect(cSig && cSig.complex && Array.from(cSig.re)).toEqual([0.5, 1, 1.5]);
    expect(cSig && cSig.complex && Array.from(cSig.im)).toEqual([-0.25, -0.5, -0.75]);
  });
});

// ---------------------------------------------------------------------------
// 4. Cut-off files and hostile headers
// ---------------------------------------------------------------------------

describe("Untrusted input: cut-off files and hostile headers", () => {
  it("handles cut-off binary and ASCII files at many lengths without throwing", () => {
    const samples = [
      readBuffer("rc-filter/binary/myac.ac"),
      readBuffer("rc-filter/binary/tran1.tran.tran"),
      readBuffer("rc-ladder/binary/swp_t-001_swp_r-001_tran1.tran.tran"),
      readBuffer("rc-filter/ascii/tran1.tran.tran"),
    ];

    for (const full of samples) {
      const cutFractions = [0, 0.001, 0.01, 0.05, 0.15, 0.35, 0.5, 0.75, 0.9, 0.99];
      for (const frac of cutFractions) {
        const cutLen = Math.floor(full.byteLength * frac);
        const sliced = full.slice(0, cutLen);
        const insp = inspectSpectreFile(sliced);
        if (insp.ok && insp.analyses[0]?.openable) {
          const info = insp.analyses[0];
          const firstSig = info.signals.find((s) => s.supported);
          if (firstSig) {
            const read = readSpectreSignals(sliced, info, [firstSig.name]);
            expect(typeof read.ok).toBe("boolean");
          }
        }
      }
    }

    // Specifically verify mid-value truncation returns complete points + truncated warning.
    const acFull = readBuffer("rc-filter/binary/myac.ac");
    const acMid = acFull.slice(0, 3400);
    const acInsp = inspectSpectreFile(acMid);
    expect(acInsp.ok).toBe(true);
    if (acInsp.ok && acInsp.analyses[0]) {
      const acRead = readSpectreSignals(acMid, acInsp.analyses[0], ["out"]);
      expect(acRead.ok).toBe(true);
      if (acRead.ok) {
        expect(acRead.x.length).toBeGreaterThan(0);
        expect(acRead.x.length).toBeLessThan(21);
        expect(acRead.truncated).toBe(true);
        expect(acRead.warnings.length).toBeGreaterThan(0);
      }
    }
  });

  it("refuses hostile psfbin headers (self-link, backwards link, huge counts, deep struct nesting)", () => {
    // 1) Self-link (0x15 pointing to 4)
    const selfLink = new BinWriter();
    selfLink.u32(0x200); selfLink.u32(0x15); selfLink.u32(4); selfLink.propStr("PSFversion", "1.1");
    expect(inspectSpectreFile(selfLink.toArrayBuffer()).ok).toBe(false);

    // 2) Huge array dimension (0x7fffffff)
    const hugeArray = buildPsfBinFile({
      headerCode: 0x200,
      headerBody: (w) => { w.propStr("PSFversion", "1.1"); },
      typesBody: (w) => {
        w.u32(0x10); w.u32(1); w.str("bomb"); w.u32(1); w.u32(0x7fffffff); w.u32(11);
      },
      sweepsBody: () => {},
      tracesBody: () => {},
      valuesBody: () => {},
    });
    expect(inspectSpectreFile(hugeArray).ok).toBe(false);

    // 3) Huge group member count
    const hugeGroup = buildPsfBinFile({
      headerCode: 0x200,
      headerBody: (w) => { w.propStr("PSFversion", "1.1"); },
      typesBody: (w) => { w.u32(0x10); w.u32(1); w.str("V"); w.u32(0); w.u32(11); },
      sweepsBody: (w) => { w.u32(0x10); w.u32(2); w.str("time"); w.u32(1); },
      tracesBody: (w) => { w.u32(0x11); w.u32(3); w.str("grp"); w.u32(999999); },
      valuesBody: () => {},
    });
    expect(inspectSpectreFile(hugeGroup).ok).toBe(false);

    // 4) Struct nested > 16 levels deep
    const deepStruct = buildPsfBinFile({
      headerCode: 0x200,
      headerBody: (w) => { w.propStr("PSFversion", "1.1"); },
      typesBody: (w) => {
        for (let d = 0; d < 20; d++) {
          w.u32(0x10); w.u32(d + 1); w.str(`s${d}`); w.u32(0); w.u32(16);
        }
        w.u32(0x10); w.u32(99); w.str("leaf"); w.u32(0); w.u32(11);
        for (let d = 0; d < 20; d++) w.u32(0x12);
      },
      sweepsBody: () => {},
      tracesBody: () => {},
      valuesBody: () => {},
    });
    expect(inspectSpectreFile(deepStruct).ok).toBe(false);

    // 5) Overlong signal name (> 1,024 chars)
    const longName = "x".repeat(1200);
    const longAsc = `HEADER\n"PSFversion" "1.00"\nTYPE\n"${longName}" FLOAT DOUBLE\nEND\n`;
    expect(inspectSpectreFile(new TextEncoder().encode(longAsc).buffer).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 5. Nutmeg (real, complex, ASCII, both byte orders, multi-plot, missing newline, LTspice)
// ---------------------------------------------------------------------------

describe("Nutmeg (.raw) decoder and LTspice refusal", () => {
  it("decodes big-endian Spectre and little-endian ngspice real binary plots", () => {
    for (const littleEndian of [false, true]) {
      const buf = buildNutmegBuffer([{
        plotname: "Transient Analysis",
        flags: "real",
        variables: [
          { name: "time", type: "time" },
          { name: "v(out)", type: "voltage" },
          { name: "i(v1)", type: "current" },
        ],
        mode: "binary",
        littleEndian,
        rows: [
          [0, 0, 0],
          [1e-6, 0.5, 1e-3],
          [2e-6, 1.0, 2e-3],
          [3e-6, 0.8, 1.5e-3],
        ],
      }]);

      const insp = inspectSpectreFile(buf);
      expect(insp.ok).toBe(true);
      if (!insp.ok) continue;
      const info = insp.analyses[0];
      expect(info?.openable).toBe(true);
      expect(info?.sweep?.domain).toBe("time");
      expect(info?.sweep?.unit).toBe("s");
      expect(info?.signals.map((s) => [s.name, s.unit])).toEqual([
        ["v(out)", "V"],
        ["i(v1)", "A"],
      ]);
      if (!info) continue;
      const read = readSpectreSignals(buf, info, ["v(out)", "i(v1)"]);
      expect(read.ok).toBe(true);
      if (!read.ok) continue;
      expect(Array.from(read.x)).toEqual([0, 1e-6, 2e-6, 3e-6]);
      const vOut = read.signals[0];
      expect(vOut && !vOut.complex && Array.from(vOut.values)).toEqual([0, 0.5, 1.0, 0.8]);
    }
  });

  it("decodes complex binary plots (using sweep real part), ASCII Values:, multi-plot, and missing newline before Variables:", () => {
    const buf = buildNutmegBuffer([
      {
        plotname: "DC transfer characteristic",
        flags: "real",
        variables: [
          { name: "v-sweep", type: "voltage" },
          { name: "v(out)", type: "voltage" },
        ],
        mode: "binary",
        littleEndian: false,
        rows: [[0, 0], [1, 0.5], [2, 1.0]],
      },
      {
        plotname: "AC Analysis",
        flags: "complex",
        omitNewlineBeforeVariables: true,
        variables: [
          { name: "frequency", type: "frequency" },
          { name: "v(out)", type: "voltage" },
        ],
        mode: "binary",
        littleEndian: false,
        rows: [
          [[100, 0], [1, 0]],
          [[1000, 0], [0.5, -0.5]],
          [[10000, 0], [0, -0.1]],
        ],
      },
    ]);

    const insp = inspectSpectreFile(buf);
    expect(insp.ok).toBe(true);
    if (!insp.ok) return;
    expect(insp.analyses.length).toBe(2);
    expect(insp.analyses[0]?.openable).toBe(false);
    expect(insp.analyses[0]?.disabledReason).toBe(UNSUPPORTED_SWEEP_REASON);

    const acInfo = insp.analyses[1];
    expect(acInfo?.openable).toBe(true);
    expect(acInfo?.hasComplexSignals).toBe(true);
    if (!acInfo) return;
    const read = readSpectreSignals(buf, acInfo, ["v(out)"]);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(Array.from(read.x)).toEqual([100, 1000, 10000]);
    const sig = read.signals[0];
    expect(sig && sig.complex && Array.from(sig.re)).toEqual([1, 0.5, 0]);
    expect(sig && sig.complex && Array.from(sig.im)).toEqual([0, -0.5, -0.1]);

    // ASCII Values: complex plot
    const asciiBuf = buildNutmegBuffer([{
      plotname: "AC Analysis",
      flags: "complex",
      variables: [
        { name: "frequency", type: "frequency" },
        { name: "v(n1)", type: "voltage" },
      ],
      mode: "values",
      rows: [
        [[10, 0], [1, 0]],
        [[100, 0], [0.707, -0.707]],
      ],
    }]);
    const aInsp = inspectSpectreFile(asciiBuf);
    expect(aInsp.ok).toBe(true);
    if (!aInsp.ok || !aInsp.analyses[0]) return;
    const aRead = readSpectreSignals(asciiBuf, aInsp.analyses[0], ["v(n1)"]);
    expect(aRead.ok).toBe(true);
    if (!aRead.ok) return;
    expect(Array.from(aRead.x)).toEqual([10, 100]);
    const aSig = aRead.signals[0];
    expect(aSig && aSig.complex && Array.from(aSig.im)).toEqual([0, -0.707]);
  });

  it("refuses variable numbers that do not count from 0, because they say where the values are", () => {
    for (const second of [0, 2]) {
      const header = new TextEncoder().encode([
        "Title: Bad index", "Plotname: Transient Analysis", "Flags: real", "No. Variables: 2", "No. Points: 4", "Variables:",
        "\t0\ttime\ttime", `\t${second}\tout\tvoltage`, "Binary:",
      ].join("\n") + "\n");
      const values = new DataView(new ArrayBuffer(4 * 2 * 8));
      for (let point = 0; point < 4; point += 1) {
        values.setFloat64(point * 16, point, true);
        values.setFloat64(point * 16 + 8, point + 5, true);
      }
      const file = new Uint8Array(header.byteLength + values.byteLength);
      file.set(header);
      file.set(new Uint8Array(values.buffer), header.byteLength);
      expect(inspectSpectreFile(file.buffer)).toMatchObject({ ok: false, error: expect.stringContaining(`variable index "${second}"`) });
    }
  });

  it("refuses Nutmeg binary payload whose sweep is invalid in both byte orders", () => {
    const header = [
      "Title: Bad bytes",
      "Plotname: Transient Analysis",
      "Flags: real",
      "No. Variables: 2",
      "No. Points: 3",
      "Variables:",
      "\t0\ttime\ttime",
      "\t1\tv(out)\tvoltage",
      "Binary:",
    ].join("\n") + "\n";
    const headBytes = new TextEncoder().encode(header);
    const garbage = new Uint8Array(3 * 2 * 8);
    garbage.fill(0xff); // All NaN in both BE and LE
    const out = new Uint8Array(headBytes.byteLength + garbage.byteLength);
    out.set(headBytes, 0);
    out.set(garbage, headBytes.byteLength);
    const insp = inspectSpectreFile(out.buffer);
    expect(insp.ok).toBe(false);
  });

  it("refuses LTspice .raw files (UTF-16 header and Command: LTspice)", () => {
    // UTF-16LE with BOM
    const text = "Title: * circuit.asc\r\nDate: Mon\r\nPlotname: Transient Analysis\r\nFlags: real\r\n";
    const u16 = new Uint8Array(2 + text.length * 2);
    u16[0] = 0xff;
    u16[1] = 0xfe;
    for (let i = 0; i < text.length; i++) {
      u16[2 + i * 2] = text.charCodeAt(i) & 0xff;
      u16[2 + i * 2 + 1] = 0;
    }
    const r1 = inspectSpectreFile(u16.buffer);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.error).toBe(LTSPICE_UNSUPPORTED_REASON);

    // ASCII header with Command: Linear Technology Corporation LTspice
    const ltAscii = buildNutmegBuffer([{
      plotname: "Transient Analysis",
      command: "Linear Technology Corporation LTspice XVII",
      flags: "real",
      variables: [{ name: "time", type: "time" }, { name: "V(out)", type: "voltage" }],
      mode: "values",
      rows: [[0, 0], [1e-6, 1]],
    }]);
    const r2 = inspectSpectreFile(ltAscii);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.error).toBe(LTSPICE_UNSUPPORTED_REASON);
  });
});

// ---------------------------------------------------------------------------
// 6. PSF ASCII quirks, duplicate X drop, complex conversion & replacement by signal name
// ---------------------------------------------------------------------------

describe("PSF ASCII quirks, trace conversion, and replacement by signal name", () => {
  it("handles missing END, literal backslashes in names, groups, and repeated X points", () => {
    const text = [
      "HEADER",
      '"PSFversion" "1.00"',
      '"simulator" "spectre"',
      '"analysis type" "tran"',
      '"analysis name" "t_edge"',
      "TYPE",
      '"sweep" FLOAT DOUBLE',
      '"V" FLOAT DOUBLE PROP("units" "V")',
      "SWEEP",
      '"time" "sweep" PROP("units" "s")',
      "TRACE",
      '"grp" GROUP 2',
      '"M1\\&2" "V"',
      '"sig\\"q" "V"',
      "VALUE",
      '"time" 0.0',
      '"grp" (1.0 2.0)',
      '"time" 1.0e-6',
      '"grp" (3.0 4.0)',
      '"time" 1.0e-6',
      '"grp" (3.5 4.5)',
      '"time" 2.0e-6',
      '"grp" (5.0 6.0)',
      // Intentionally no END!
    ].join("\n");

    const buf = new TextEncoder().encode(text).buffer;
    const insp = inspectSpectreFile(buf);
    expect(insp.ok).toBe(true);
    if (!insp.ok || !insp.analyses[0]) return;
    const info = insp.analyses[0];
    expect(info.signals.map((s) => s.name)).toEqual(["M1\\&2", 'sig"q']);

    const read = readSpectreSignals(buf, info, ["M1\\&2", 'sig"q']);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.droppedDuplicateX).toBe(1);
    expect(Array.from(read.x)).toEqual([0, 1e-6, 2e-6]);
    const s0 = read.signals[0];
    expect(s0 && !s0.complex && Array.from(s0.values)).toEqual([1.0, 3.5, 5.0]);
  });

  it("converts complex signals with dBV/dB units, magnitude 0 floor, phase in Degrees, and supports replacement by signal name", async () => {
    const file = makeMemoryFile("myac.ac", readBuffer("rc-filter/binary/myac.ac"));
    const inspected = await inspectSingleSpectreFile(file);
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) return;
    const entry = inspected.entries[0];
    expect(entry?.info).toBeTruthy();
    if (!entry?.info) return;

    const decoded = readSpectreSignals(await file.readAll(), entry.info, ["out"]);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    // Test mag-db with voltage -> dBV, and synthetic 0 magnitude -> SPECTRE_DB_FLOOR (-300)
    const withZero = {
      ...decoded,
      signals: [{
        name: "out",
        unit: "V",
        complex: true as const,
        re: Float64Array.from([0, 1, 0]),
        im: Float64Array.from([0, 0, -1]),
      }, {
        name: "i_out",
        unit: "A",
        complex: true as const,
        re: Float64Array.from([1, 1, 1]),
        im: Float64Array.from([0, 0, 0]),
      }],
      x: Float64Array.from([1, 10, 100]),
    };

    const builtBoth = buildSpectreParsedFile({
      fileName: "sim/myac",
      analysis: entry.info,
      decoded: withZero,
      complexDisplay: "mag-db-phase",
      sweptParams: [{ name: "R1:r", value: "1000" }],
    });
    expect(builtBoth.ok).toBe(true);
    if (!builtBoth.ok) return;

    expect(builtBoth.parsed.format).toBe("spectre");
    expect(builtBoth.parsed.meta["Simulator"]).toBe("spectre");
    expect(builtBoth.parsed.meta["Swept Values"]).toBe("R1:r = 1000");

    const outDb = builtBoth.parsed.traces[0];
    const outPhase = builtBoth.parsed.traces[1];
    const curDb = builtBoth.parsed.traces[2];
    expect(outDb?.dn).toBe("sim/myac out dB");
    expect(outDb?.units).toEqual({ x: "Hz", y: "dBV" });
    expect(outDb?.data[0]?.amp).toBe(SPECTRE_DB_FLOOR);
    expect(outDb?.data[1]?.amp).toBeCloseTo(0, 10);

    expect(outPhase?.dn).toBe("sim/myac out phase");
    expect(outPhase?.units).toEqual({ x: "Hz", y: "Degrees" });
    expect(outPhase?.data[2]?.amp).toBeCloseTo(-90, 10);

    expect(curDb?.units).toEqual({ x: "Hz", y: "dB" });

    // Replacing by signal name through prepareOpenInput preserves trace identity.
    const firstOpen = prepareOpenInput({
      parsed: builtBoth.parsed,
      rawText: builtBoth.summaryText,
      fileId: "f-1",
      fileName: "sim/myac",
    });
    expect(firstOpen.ok).toBe(true);
    if (!firstOpen.ok) return;

    const secondOpen = prepareOpenInput({
      parsed: builtBoth.parsed,
      rawText: builtBoth.summaryText,
      fileId: "f-2",
      fileName: "sim/myac",
      prior: firstOpen.file,
    });
    expect(secondOpen.ok).toBe(true);
    if (!secondOpen.ok) return;
    expect(secondOpen.replacementMatches.length).toBe(4);
    expect(secondOpen.file.traces[0]?.id).toBe(firstOpen.file.traces[0]?.id);
  });
});

// ---------------------------------------------------------------------------
// 7. Prefix inspection pointCount accuracy & lazy >50 MB Nutmeg range reading
// ---------------------------------------------------------------------------

describe("Lazy inspection accuracy and memory bounds", () => {
  it("computes real pointCount from forward link on >256 KB psfbin without PSF sweep points, and leaves it null when unknown", async () => {
    const buildLargeRowPsfBin = (knownEndLink: boolean): ArrayBuffer => {
      const nPoints = 10_000;
      const b0 = new BinWriter();
      b0.propStr("PSFversion", "1.1");
      b0.propStr("analysis type", "ac");
      b0.propStr("analysis name", "big_ac");
      // Intentionally omit "PSF sweep points"

      const b1 = new BinWriter();
      b1.u32(0x10); b1.u32(1); b1.str("sweep"); b1.u32(0); b1.u32(11);
      b1.u32(0x10); b1.u32(2); b1.str("V"); b1.u32(0); b1.u32(12); b1.propStr("units", "V");

      const b2 = new BinWriter();
      b2.u32(0x10); b2.u32(10); b2.str("freq"); b2.u32(1); b2.propStr("units", "Hz");

      const b3 = new BinWriter();
      b3.u32(0x10); b3.u32(20); b3.str("out"); b3.u32(2);

      // Each row: (8 + 8) sweep + (8 + 16) complex trace = 40 bytes -> 400,000 bytes (> 256 KB).
      const valuesBytes = nPoints * 40;
      const a0 = new Uint8Array(b0.toArrayBuffer());
      const a1 = new Uint8Array(b1.toArrayBuffer());
      const a2 = new Uint8Array(b2.toArrayBuffer());
      const a3 = new Uint8Array(b3.toArrayBuffer());

      const s0 = 0;
      const s1 = s0 + 12 + a0.byteLength;
      const s2 = s1 + 12 + a1.byteLength;
      const s3 = s2 + 12 + a2.byteLength;
      const s4 = s3 + 12 + a3.byteLength;
      const endStart = s4 + 12 + valuesBytes;

      const total = new ArrayBuffer(endStart);
      const u8 = new Uint8Array(total);
      const dv = new DataView(total);
      const writeSec = (off: number, code: number, fwd: number, body: Uint8Array): void => {
        dv.setUint32(off, code, false);
        dv.setUint32(off + 4, 0x15, false);
        dv.setUint32(off + 8, fwd, false);
        u8.set(body, off + 12);
      };
      writeSec(s0, 0x200, s1 + 4, a0);
      writeSec(s1, 1, s2 + 4, a1);
      writeSec(s2, 2, s3 + 4, a2);
      writeSec(s3, 3, s4 + 4, a3);
      dv.setUint32(s4, 4, false);
      dv.setUint32(s4 + 4, 0x15, false);
      dv.setUint32(s4 + 8, knownEndLink ? endStart + 4 : 0xffffffff, false);
      return total;
    };

    // Case A: valid forward link -> exact 10,000 points from real section size without calling readAll()
    const bufKnown = buildLargeRowPsfBin(true);
    let readAllCalledA = false;
    const fileKnown: SpectreFolderFile = {
      name: "big_ac.ac",
      relativePath: "big_ac.ac",
      size: bufKnown.byteLength,
      readHead: async (n) => bufKnown.slice(0, Math.min(bufKnown.byteLength, n)),
      readRange: async (s, e) => bufKnown.slice(s, e),
      readAll: async () => { readAllCalledA = true; return bufKnown; },
    };
    const resA = await inspectSpectreFileLazy(fileKnown);
    expect(readAllCalledA).toBe(false);
    expect(resA.ok).toBe(true);
    if (resA.ok) {
      expect(resA.analyses[0]?.openable).toBe(true);
      expect(resA.analyses[0]?.pointCount).toBe(10_000);
    }

    // Case B: unknown forward link (0xffffffff) -> pointCount MUST be null, never estimated from prefix
    const bufUnknown = buildLargeRowPsfBin(false);
    let readAllCalledB = false;
    const fileUnknown: SpectreFolderFile = {
      name: "big_ac_open.ac",
      relativePath: "big_ac_open.ac",
      size: bufUnknown.byteLength,
      readHead: async (n) => bufUnknown.slice(0, Math.min(bufUnknown.byteLength, n)),
      readRange: async (s, e) => bufUnknown.slice(s, e),
      readAll: async () => { readAllCalledB = true; return bufUnknown; },
    };
    const resB = await inspectSpectreFileLazy(fileUnknown);
    expect(readAllCalledB).toBe(false);
    expect(resB.ok).toBe(true);
    if (resB.ok) {
      expect(resB.analyses[0]?.openable).toBe(true);
      expect(resB.analyses[0]?.pointCount).toBeNull();
    }
  });

  it("inspects >50 MB multi-plot Nutmeg binary and >50 MB Nutmeg ASCII without calling readAll()", async () => {
    const enc = new TextEncoder();

    // Virtual 64+ MB multi-plot Nutmeg binary file:
    // Plot 0: 4,000,000 points x 2 real f64 vars = 64,000,000 bytes (big-endian)
    // Plot 1: 3 points x 2 complex f64 vars = 96 bytes (big-endian)
    const p0Points = 4_000_000;
    const p0PayloadBytes = p0Points * 2 * 8; // 64 MB
    const h0 = enc.encode([
      "Title: Huge Tran + AC",
      "Date: Mon Dec 21 2026",
      "Plotname: Transient Analysis",
      "Flags: real",
      "No. Variables: 2",
      `No. Points: ${p0Points}`,
      "Variables:",
      "\t0\ttime\ttime",
      "\t1\tv(out)\tvoltage",
      "Binary:",
    ].join("\n") + "\n");

    const p0Start = h0.byteLength;
    const p0End = p0Start + p0PayloadBytes;

    const h1 = enc.encode([
      "Title: Huge Tran + AC",
      "Date: Mon Dec 21 2026",
      "Plotname: AC Analysis",
      "Flags: complex",
      "No. Variables: 2",
      "No. Points: 3",
      "Variables:",
      "\t0\tfrequency\tfrequency",
      "\t1\tv(out)\tvoltage",
      "Binary:",
    ].join("\n") + "\n");

    const p1Start = p0End + h1.byteLength;
    const p1Payload = new ArrayBuffer(3 * 2 * 16);
    const p1Dv = new DataView(p1Payload);
    const freqs = [10, 100, 1000];
    for (let i = 0; i < 3; i++) {
      const off = i * 32;
      p1Dv.setFloat64(off, freqs[i] ?? 0, false);
      p1Dv.setFloat64(off + 8, 0, false);
      p1Dv.setFloat64(off + 16, 1, false);
      p1Dv.setFloat64(off + 24, -0.1 * i, false);
    }
    const p1Bytes = new Uint8Array(p1Payload);
    const totalSize = p1Start + p1Bytes.byteLength;
    expect(totalSize).toBeGreaterThan(60 * 1024 * 1024);

    let binReadAllCalls = 0;
    let binBytesRead = 0;
    const readVirtualRange = async (start: number, end: number): Promise<ArrayBuffer> => {
      const s = Math.max(0, Math.min(totalSize, start));
      const e = Math.max(s, Math.min(totalSize, end));
      binBytesRead += e - s;
      const out = new ArrayBuffer(e - s);
      const outU8 = new Uint8Array(out);
      const outDv = new DataView(out);

      const copySlice = (src: Uint8Array, srcOffset: number): void => {
        const lo = Math.max(s, srcOffset);
        const hi = Math.min(e, srcOffset + src.byteLength);
        if (hi > lo) {
          outU8.set(src.subarray(lo - srcOffset, hi - srcOffset), lo - s);
        }
      };

      copySlice(h0, 0);
      copySlice(h1, p0End);
      copySlice(p1Bytes, p1Start);

      // Synthesize any requested points inside plot 0's 64 MB payload on the fly.
      const pLo = Math.max(s, p0Start);
      const pHi = Math.min(e, p0End);
      if (pHi > pLo) {
        const firstRow = Math.floor((pLo - p0Start) / 16);
        const lastRow = Math.floor((pHi - 1 - p0Start) / 16);
        for (let r = firstRow; r <= lastRow; r++) {
          const rowByte = p0Start + r * 16;
          if (rowByte >= s && rowByte + 8 <= e) {
            outDv.setFloat64(rowByte - s, r * 1e-9, false);
          }
          if (rowByte + 8 >= s && rowByte + 16 <= e) {
            outDv.setFloat64(rowByte + 8 - s, 1.0, false);
          }
        }
      }
      return out;
    };

    const bigNutmegBin: SpectreFolderFile = {
      name: "huge.raw",
      relativePath: "huge.raw",
      size: totalSize,
      readHead: (n) => readVirtualRange(0, n),
      readRange: readVirtualRange,
      readAll: async () => {
        binReadAllCalls += 1;
        throw new Error("readAll must not be called while inspecting a >50 MB Nutmeg file");
      },
    };

    const folderRes = await inspectSpectreFolder([bigNutmegBin], "big-sim");
    expect(binReadAllCalls).toBe(0);
    expect(binBytesRead).toBeLessThan(512 * 1024);
    expect(folderRes.ok).toBe(true);
    if (!folderRes.ok) return;
    expect(folderRes.entries.length).toBe(2);
    expect(folderRes.entries[0]?.openable).toBe(true);
    expect(folderRes.entries[0]?.pointCount).toBe(p0Points);
    expect(folderRes.entries[0]?.largeFileWarning).toBe(true);
    expect(folderRes.entries[1]?.openable).toBe(true);
    expect(folderRes.entries[1]?.pointCount).toBe(3);

    // Virtual 60 MB Nutmeg ASCII Values: file
    const ascHeader = enc.encode([
      "Title: Huge ASCII",
      "Date: Mon Dec 21 2026",
      "Plotname: Transient Analysis",
      "Flags: real",
      "No. Variables: 2",
      "No. Points: 1000000",
      "Variables:",
      "\t0\ttime\ttime",
      "\t1\tv(out)\tvoltage",
      "Values:",
      " 0\t0.0",
      "\t0.0",
    ].join("\n") + "\n");
    const ascTotal = 60 * 1024 * 1024;
    let ascReadAllCalls = 0;
    let ascBytesRead = 0;
    const readAscRange = async (start: number, end: number): Promise<ArrayBuffer> => {
      const s = Math.max(0, Math.min(ascTotal, start));
      const e = Math.max(s, Math.min(ascTotal, end));
      ascBytesRead += e - s;
      const out = new Uint8Array(e - s);
      if (s < ascHeader.byteLength) {
        const hi = Math.min(e, ascHeader.byteLength);
        out.set(ascHeader.subarray(s, hi), 0);
      }
      return out.buffer;
    };
    const bigNutmegAsc: SpectreFolderFile = {
      name: "huge_ascii.raw",
      relativePath: "huge_ascii.raw",
      size: ascTotal,
      readHead: (n) => readAscRange(0, n),
      readRange: readAscRange,
      readAll: async () => {
        ascReadAllCalls += 1;
        throw new Error("readAll must not be called while inspecting a >50 MB Nutmeg ASCII file");
      },
    };
    const ascRes = await inspectSpectreFileLazy(bigNutmegAsc);
    expect(ascReadAllCalls).toBe(0);
    expect(ascBytesRead).toBeLessThan(128 * 1024);
    expect(ascRes.ok).toBe(true);
    if (ascRes.ok) {
      expect(ascRes.format).toBe("nutmeg-ascii");
      expect(ascRes.analyses[0]?.openable).toBe(true);
      expect(ascRes.analyses[0]?.pointCount).toBe(1_000_000);
    }
  });
});
