import { describe, expect, it } from 'vitest';
import {
  metadataFromReading,
  networkFromReading,
  skippedReading,
  validateDeviceReading,
} from '../../src/domain/plugin-reading';
import { isCellUnmeasured, parseUnmeasuredCells } from '../../src/domain/touchstone/unmeasured';
import type { DeviceReading, PluginNetwork } from '../../src/types/plugin';

function makeValid2PortNetwork(overrides?: Partial<PluginNetwork>): PluginNetwork {
  return {
    name: 'Test Filter',
    ports: 2,
    z0: 50,
    freqHz: [1e9, 2e9],
    s: {
      S11: { re: [0.1, 0.2], im: [-0.05, -0.1] },
      S21: { re: [0.8, 0.7], im: [0.1, 0.2] },
    },
    ...overrides,
  };
}

describe('typed arrays and skipped readings', () => {
  it('takes Float64Array and Float32Array in a network and gives plain arrays', () => {
    const checked = validateDeviceReading({ kind: 'network', network: {
      name: 'Typed', ports: 1, z0: 50, freqHz: Float64Array.of(1e9, 2e9),
      s: { S11: { re: Float32Array.of(0.5, 0.25), im: Float64Array.of(0, -0.5) } },
    } });
    expect(checked).toEqual({ ok: true, reading: { kind: 'network', network: {
      name: 'Typed', ports: 1, z0: 50, freqHz: [1e9, 2e9], s: { S11: { re: [0.5, 0.25], im: [0, -0.5] } },
    } } });
  });

  it.each([
    [{ freqHz: Float64Array.of(1e9, NaN) }, /finite, non-negative/],
    [{ freqHz: Float64Array.of(2e9, 1e9) }, /strictly increasing/],
    [{ freqHz: Uint8Array.of(1, 2) }, /must be an array, Float64Array or Float32Array/],
    [{ s: { S11: { re: Float64Array.of(1), im: Float64Array.of(1, 2) } } }, /matching freqHz length/],
    [{ s: { S11: { re: Float64Array.of(1, Infinity), im: [1, 2] } } }, /non-finite/],
    [{ s: { S11: { re: Uint8Array.of(1, 2), im: [1, 2] } } }, /matching freqHz length/],
  ])('refuses wrong typed arrays %#', (overrides, reason) => {
    const checked = validateDeviceReading({ kind: 'network', network: { ...makeValid2PortNetwork(), ...overrides } });
    expect(checked).toMatchObject({ ok: false, reason: expect.stringMatching(reason) });
  });

  it('reads a skipped reading and bounds its reason', () => {
    expect(skippedReading({ kind: 'skipped' })).toEqual({ kind: 'skipped' });
    expect(skippedReading({ kind: 'skipped', reason: ` No trigger ${'x'.repeat(200)}` })?.reason).toHaveLength(120);
    expect(skippedReading({ kind: 'skipped', reason: 5 })).toEqual({ kind: 'skipped' });
    for (const other of [null, 'skipped', makeValid2PortReading(), Object.create({ kind: 'skipped' })]) expect(skippedReading(other)).toBeNull();
  });
});

function makeValid2PortReading(networkOverrides?: Partial<PluginNetwork>): DeviceReading {
  return {
    kind: 'network',
    network: makeValid2PortNetwork(networkOverrides),
  };
}

function assertRejection(input: unknown, expectedPattern?: RegExp): void {
  const result = validateDeviceReading(input);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(typeof result.reason).toBe('string');
  expect(result.reason.trim().length).toBeGreaterThan(0);
  expect(result.reason).toMatch(/^[A-Z].*\.$/);
  if (expectedPattern) {
    expect(result.reason).toMatch(expectedPattern);
  }
}

describe('validateDeviceReading', () => {
  it('accepts valid 1-port and 2-port readings', () => {
    const onePortInput: unknown = {
      kind: 'network',
      network: {
        name: '1-Port Load',
        ports: 1,
        z0: 50,
        freqHz: [0, 1e6, 2e6],
        s: {
          S11: { re: [0.01, 0.02, 0.03], im: [-0.01, -0.02, -0.03] },
        },
        meta: {
          Instrument: 'TestVNA',
          Sweep: 1,
        },
      },
    };
    const res1 = validateDeviceReading(onePortInput);
    expect(res1.ok).toBe(true);
    if (res1.ok) {
      expect(res1.reading.kind).toBe('network');
      expect(res1.reading.network.ports).toBe(1);
      expect(res1.reading.network.freqHz).toEqual([0, 1e6, 2e6]);
      expect(res1.reading.network.meta).toEqual({ Instrument: 'TestVNA', Sweep: 1 });
    }

    const twoPortInput: unknown = makeValid2PortReading();
    const res2 = validateDeviceReading(twoPortInput);
    expect(res2.ok).toBe(true);
    if (res2.ok) {
      expect(res2.reading.network.name).toBe('Test Filter');
      expect(res2.reading.network.ports).toBe(2);
      expect(Object.keys(res2.reading.network.s)).toEqual(['S11', 'S21']);
    }
  });

  it('accepts boundary limits: 120-char name, 4 ports, 20001 points, and 50 meta entries', () => {
    const maxPoints = 20001;
    const freqHz = Array.from({ length: maxPoints }, (_, i) => i * 1000);
    const re = Array.from({ length: maxPoints }, () => 0.5);
    const im = Array.from({ length: maxPoints }, () => -0.25);
    const meta: Record<string, string | number> = {};
    for (let i = 0; i < 50; i++) {
      meta[`k${i}`] = i % 2 === 0 ? `val-${i}` : i;
    }

    const res = validateDeviceReading({
      kind: 'network',
      network: {
        name: 'A'.repeat(120),
        ports: 4,
        z0: 75,
        freqHz,
        s: { S44: { re, im } },
        meta,
      },
    });
    expect(res.ok).toBe(true);
  });

  it('rejects non-object, null, array, and non-plain built-in top-level inputs', () => {
    assertRejection(null, /object/i);
    assertRejection(undefined, /object/i);
    assertRejection(42, /object/i);
    assertRejection('network', /object/i);
    assertRejection(true, /object/i);
    assertRejection([], /object/i);
    assertRejection(new Date(), /object/i);
    assertRejection(new Map(), /object/i);
    assertRejection(/re/, /object/i);
  });

  it('rejects non-plain built-in objects for network, s, s entries, and meta while accepting Object.create(null)', () => {
    assertRejection({ kind: 'network', network: new Date() }, /network/i);
    assertRejection({ kind: 'network', network: new Map() }, /network/i);
    assertRejection({ kind: 'network', network: /re/ }, /network/i);

    assertRejection({ kind: 'network', network: { ...makeValid2PortNetwork(), s: new Map() } }, /s-parameter/i);
    assertRejection({ kind: 'network', network: { ...makeValid2PortNetwork(), s: new Date() } }, /s-parameter/i);
    assertRejection({ kind: 'network', network: { ...makeValid2PortNetwork(), s: { S11: new Date() } } }, /'re' and 'im'/);

    assertRejection({ kind: 'network', network: { ...makeValid2PortNetwork(), meta: new Date() } }, /metadata/i);
    assertRejection({ kind: 'network', network: { ...makeValid2PortNetwork(), meta: new Map() } }, /metadata/i);
    assertRejection({ kind: 'network', network: { ...makeValid2PortNetwork(), meta: /re/ } }, /metadata/i);

    const nullProtoS11 = Object.assign(Object.create(null) as Record<string, unknown>, {
      re: [0.1, 0.2],
      im: [-0.05, -0.1],
    });
    const nullProtoS = Object.assign(Object.create(null) as Record<string, unknown>, {
      S11: nullProtoS11,
    });
    const nullProtoMeta = Object.assign(Object.create(null) as Record<string, unknown>, {
      Source: 'NullProto',
    });
    const nullProtoNet = Object.assign(Object.create(null) as Record<string, unknown>, {
      name: 'Null Proto Reading',
      ports: 1,
      z0: 50,
      freqHz: [1e9, 2e9],
      s: nullProtoS,
      meta: nullProtoMeta,
    });
    const nullProtoReading = Object.assign(Object.create(null) as Record<string, unknown>, {
      kind: 'network',
      network: nullProtoNet,
    });

    const res = validateDeviceReading(nullProtoReading);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.reading.network.name).toBe('Null Proto Reading');
      expect(res.reading.network.meta).toEqual({ Source: 'NullProto' });
    }
  });

  it('rejects invalid or missing kind', () => {
    assertRejection({}, /kind/i);
    assertRejection({ kind: 'spectrum', network: makeValid2PortNetwork() }, /kind/i);
    assertRejection({ kind: 123, network: makeValid2PortNetwork() }, /kind/i);
  });

  it('rejects missing or non-object network', () => {
    assertRejection({ kind: 'network' }, /network/i);
    assertRejection({ kind: 'network', network: null }, /network/i);
    assertRejection({ kind: 'network', network: [] }, /network/i);
    assertRejection({ kind: 'network', network: 'bad' }, /network/i);
  });

  it('rejects empty, whitespace-only, non-string, or >120 char network names', () => {
    assertRejection(makeValid2PortReading({ name: '' }), /name/i);
    assertRejection(makeValid2PortReading({ name: '   \t\n  ' }), /name/i);
    assertRejection(makeValid2PortReading({ name: 'x'.repeat(121) }), /120/);
    assertRejection({
      kind: 'network',
      network: { ...makeValid2PortNetwork(), name: 42 },
    }, /name/i);
  });

  it('rejects invalid port counts (0, 17, 1.5, NaN, non-number)', () => {
    assertRejection(makeValid2PortReading({ ports: 0 }), /port/i);
    assertRejection(makeValid2PortReading({ ports: 17 }), /port/i);
    assertRejection(makeValid2PortReading({ ports: -1 }), /port/i);
    assertRejection(makeValid2PortReading({ ports: 1.5 }), /port/i);
    assertRejection(makeValid2PortReading({ ports: Number.NaN }), /port/i);
    assertRejection({
      kind: 'network',
      network: { ...makeValid2PortNetwork(), ports: '2' },
    }, /port/i);
  });

  it('rejects invalid reference impedance z0 (0, -50, Infinity, NaN, non-number)', () => {
    assertRejection(makeValid2PortReading({ z0: 0 }), /z0|impedance/i);
    assertRejection(makeValid2PortReading({ z0: -50 }), /z0|impedance/i);
    assertRejection(makeValid2PortReading({ z0: Number.POSITIVE_INFINITY }), /z0|impedance/i);
    assertRejection(makeValid2PortReading({ z0: Number.NEGATIVE_INFINITY }), /z0|impedance/i);
    assertRejection(makeValid2PortReading({ z0: Number.NaN }), /z0|impedance/i);
    assertRejection({
      kind: 'network',
      network: { ...makeValid2PortNetwork(), z0: '50' },
    }, /z0|impedance/i);
  });

  it('rejects freqHz with <2 points, >100001 points, or non-array', () => {
    assertRejection({
      kind: 'network',
      network: {
        ...makeValid2PortNetwork(),
        freqHz: [],
        s: { S11: { re: [], im: [] } },
      },
    }, /2 and 100,001/);
    assertRejection({
      kind: 'network',
      network: {
        ...makeValid2PortNetwork(),
        freqHz: [1e9],
        s: { S11: { re: [0.1], im: [0.2] } },
      },
    }, /2 and 100,001/);

    const tooMany = 100_002;
    assertRejection({
      kind: 'network',
      network: {
        ...makeValid2PortNetwork(),
        freqHz: Array.from({ length: tooMany }, (_, i) => i + 1),
        s: {
          S11: {
            re: Array.from({ length: tooMany }, () => 0),
            im: Array.from({ length: tooMany }, () => 0),
          },
        },
      },
    }, /2 and 100,001/);

    assertRejection({
      kind: 'network',
      network: { ...makeValid2PortNetwork(), freqHz: '1e9,2e9' },
    }, /frequency/i);
  });

  it('rejects negative, non-increasing, duplicate, NaN, and Infinity frequencies', () => {
    assertRejection(makeValid2PortReading({ freqHz: [-1, 1e9] }), /frequenc/i);
    assertRejection(makeValid2PortReading({ freqHz: [2e9, 1e9] }), /increasing/i);
    assertRejection(makeValid2PortReading({ freqHz: [1e9, 1e9] }), /increasing/i);
    assertRejection(makeValid2PortReading({ freqHz: [1e9, Number.NaN] }), /frequenc/i);
    assertRejection(makeValid2PortReading({ freqHz: [1e9, Number.POSITIVE_INFINITY] }), /frequenc/i);
    assertRejection(makeValid2PortReading({ freqHz: [Number.NEGATIVE_INFINITY, 1e9] }), /frequenc/i);
    assertRejection({
      kind: 'network',
      network: { ...makeValid2PortNetwork(), freqHz: ['1e9', 2e9] },
    }, /frequenc/i);
  });

  it('rejects empty or non-object s', () => {
    assertRejection(makeValid2PortReading({ s: {} }), /at least one/i);
    assertRejection({
      kind: 'network',
      network: { ...makeValid2PortNetwork(), s: null },
    }, /s-parameter/i);
    assertRejection({
      kind: 'network',
      network: { ...makeValid2PortNetwork(), s: [] },
    }, /s-parameter/i);
  });

  it('rejects invalid S-parameter keys for the port count', () => {
    const onePortBase: PluginNetwork = {
      name: 'One Port',
      ports: 1,
      z0: 50,
      freqHz: [1e9, 2e9],
      s: { S11: { re: [0.1, 0.2], im: [0, 0] } },
    };

    assertRejection({
      kind: 'network',
      network: { ...onePortBase, s: { S21: { re: [0.1, 0.2], im: [0, 0] } } },
    }, /S21.*1-port/);

    for (const badKey of ['S00', 's11', 'S51', 'S15', 'S111', 'Z11', 'S1_1', 'S01_1', 'S10_1']) {
      assertRejection(
        makeValid2PortReading({
          ports: 4,
          s: { [badKey]: { re: [0.1, 0.2], im: [0, 0] } },
        }),
        new RegExp(badKey),
      );
    }
  });

  it('carries 16 ports with separated two-digit names and refuses ambiguous ones', () => {
    const cell = (value: number) => ({ re: [value, value], im: [0, 0] });
    const base = { name: 'Switch', ports: 16, z0: 50, freqHz: [1e9, 2e9] };
    const result = validateDeviceReading({ kind: 'network', network: { ...base, s: { S11: cell(0.1), S1_11: cell(0.2), S11_1: cell(0.3), S16_16: cell(0.4) } } });
    if (!result.ok || result.reading.kind !== 'network') throw new Error('Expected a 16-port network.');
    const network = networkFromReading(result.reading.network);
    expect(network.portCount).toBe(16);
    expect(network.samples[0]?.sMatrix[0]?.[10]?.re).toBe(0.2);
    expect(network.samples[0]?.sMatrix[10]?.[0]?.re).toBe(0.3);
    expect(network.samples[0]?.sMatrix[15]?.[15]?.re).toBe(0.4);
    const meta = metadataFromReading(result.reading.network);
    expect(isCellUnmeasured(meta, 0, 10)).toBe(false);
    expect(isCellUnmeasured(meta, 10, 0)).toBe(false);
    expect(isCellUnmeasured(meta, 10, 1)).toBe(true);
    expect(isCellUnmeasured(meta, 0, 1)).toBe(true);
    expect(parseUnmeasuredCells(meta).size).toBe(256 - 4);
    for (const badKey of ['S111', 'S1_1', 'S17_1', 'S1_17']) {
      assertRejection({ kind: 'network', network: { ...base, s: { [badKey]: cell(0) } } }, new RegExp(badKey));
    }
  });

  it('limits the whole matrix the app has to store, also when few S-parameters are measured', () => {
    const freqHz = Array.from({ length: 100_001 }, (_, i) => i + 1);
    const zeros = freqHz.map(() => 0);
    const network = (ports: number, points: number) => ({ kind: 'network', network: {
      name: 'Dense', ports, z0: 50, freqHz: freqHz.slice(0, points), s: { S11: { re: zeros.slice(0, points), im: zeros.slice(0, points) } },
    } });
    expect(validateDeviceReading(network(3, 100_001)).ok).toBe(true);
    expect(validateDeviceReading(network(16, 3906)).ok).toBe(true);
    assertRejection(network(16, 3907), /A 16-port network may have at most 3906 points/);
    assertRejection(network(4, 62_501), /at most 62500 points/);
  });

  it('rejects mismatched re/im lengths, non-arrays, and NaN/Infinity in re/im', () => {
    assertRejection(
      makeValid2PortReading({
        s: { S11: { re: [0.1], im: [0, 0] } },
      }),
      /'re' and 'im'/,
    );
    assertRejection(
      makeValid2PortReading({
        s: { S11: { re: [0.1, 0.2], im: [0] } },
      }),
      /'re' and 'im'/,
    );
    assertRejection({
      kind: 'network',
      network: {
        ...makeValid2PortNetwork(),
        s: { S11: 'bad' },
      },
    }, /'re' and 'im'/);
    assertRejection({
      kind: 'network',
      network: {
        ...makeValid2PortNetwork(),
        s: { S11: { re: 'bad', im: [0, 0] } },
      },
    }, /'re' and 'im'/);

    assertRejection(
      makeValid2PortReading({
        s: { S11: { re: [0.1, Number.NaN], im: [0, 0] } },
      }),
      /non-finite/i,
    );
    assertRejection(
      makeValid2PortReading({
        s: { S11: { re: [0.1, 0.2], im: [0, Number.POSITIVE_INFINITY] } },
      }),
      /non-finite/i,
    );
    assertRejection(
      makeValid2PortReading({
        s: { S11: { re: [Number.NEGATIVE_INFINITY, 0.2], im: [0, 0] } },
      }),
      /non-finite/i,
    );
  });

  it('rejects non-object meta, >50 meta entries, and invalid meta values', () => {
    assertRejection({
      kind: 'network',
      network: { ...makeValid2PortNetwork(), meta: null },
    }, /metadata/i);
    assertRejection({
      kind: 'network',
      network: { ...makeValid2PortNetwork(), meta: ['a'] },
    }, /metadata/i);

    const tooManyMeta: Record<string, string> = {};
    for (let i = 0; i < 51; i++) {
      tooManyMeta[`k${i}`] = 'v';
    }
    assertRejection(makeValid2PortReading({ meta: tooManyMeta }), /50/);

    assertRejection({
      kind: 'network',
      network: { ...makeValid2PortNetwork(), meta: { ok: true } },
    }, /Metadata entry 'ok'/);
    assertRejection({
      kind: 'network',
      network: { ...makeValid2PortNetwork(), meta: { nested: { a: 1 } } },
    }, /Metadata entry 'nested'/);
    assertRejection({
      kind: 'network',
      network: { ...makeValid2PortNetwork(), meta: { badNum: Number.NaN } },
    }, /Metadata entry 'badNum'/);
    assertRejection({
      kind: 'network',
      network: { ...makeValid2PortNetwork(), meta: { infNum: Number.POSITIVE_INFINITY } },
    }, /Metadata entry 'infNum'/);
  });

  it('applies the same metadata length limits to built-in and external readings', () => {
    expect(validateDeviceReading(makeValid2PortReading({ meta: { ['k'.repeat(120)]: 'v'.repeat(500) } })).ok).toBe(true);
    assertRejection(makeValid2PortReading({ meta: { ['k'.repeat(121)]: 'v' } }), /Metadata keys must contain 1 to 120 characters/);
    assertRejection(makeValid2PortReading({ meta: { '': 'v' } }), /Metadata keys/);
    assertRejection(makeValid2PortReading({ meta: { note: 'v'.repeat(501) } }), /Metadata entry 'note' may contain at most 500 characters/);
  });
});

describe('networkFromReading', () => {
  it('builds a TouchstoneNetwork with S/Hz/RI/full/v1/spec and zero cells for unmeasured entries', () => {
    const net = networkFromReading(makeValid2PortNetwork({ z0: 75 }));
    expect(net.parameterType).toBe('S');
    expect(net.portCount).toBe(2);
    expect(net.referenceOhms).toEqual([75, 75]);
    expect(net.freqUnit).toBe('Hz');
    expect(net.dataFormat).toBe('RI');
    expect(net.comments).toEqual([]);
    expect(net.matrixFormat).toBe('full');
    expect(net.version).toBe(1);
    expect(net.cellOrder).toBe('spec');
    expect(net.samples).toHaveLength(2);

    const s0 = net.samples[0];
    expect(s0?.freq).toBe(1e9);
    expect(s0?.sMatrix[0]?.[0]).toEqual({ re: 0.1, im: -0.05 });
    expect(s0?.sMatrix[1]?.[0]).toEqual({ re: 0.8, im: 0.1 });
    // Unmeasured S12 and S22 must be zero cells
    expect(s0?.sMatrix[0]?.[1]).toEqual({ re: 0, im: 0 });
    expect(s0?.sMatrix[1]?.[1]).toEqual({ re: 0, im: 0 });

    const s1 = net.samples[1];
    expect(s1?.freq).toBe(2e9);
    expect(s1?.sMatrix[0]?.[0]).toEqual({ re: 0.2, im: -0.1 });
    expect(s1?.sMatrix[1]?.[0]).toEqual({ re: 0.7, im: 0.2 });
    expect(s1?.sMatrix[0]?.[1]).toEqual({ re: 0, im: 0 });
    expect(s1?.sMatrix[1]?.[1]).toEqual({ re: 0, im: 0 });
  });
});

describe('metadataFromReading', () => {
  it('lists missing cells under "Not measured" in row-major order and includes standard fields', () => {
    const meta = metadataFromReading(
      makeValid2PortNetwork({
        meta: { Source: 'Bench VNA', Sweep: 4 },
      }),
    );

    expect(meta).toEqual({
      Source: 'Bench VNA',
      Sweep: '4',
      Format: 'Live device',
      'Port Count': '2',
      'Data Format': 'RI',
      'Frequency Unit': 'Hz',
      Reference: '50',
      'Not measured': 'S12, S22',
    });
  });

  it('omits "Not measured" when all S-parameter cells are measured', () => {
    const meta = metadataFromReading(
      makeValid2PortNetwork({
        s: {
          S11: { re: [0.1, 0.2], im: [0, 0] },
          S12: { re: [0.1, 0.2], im: [0, 0] },
          S21: { re: [0.8, 0.7], im: [0, 0] },
          S22: { re: [0.1, 0.2], im: [0, 0] },
        },
      }),
    );

    expect(meta['Not measured']).toBeUndefined();
    expect(Object.hasOwn(meta, 'Not measured')).toBe(false);
  });

  it('ignores what a plugin says was not measured in other spellings too', () => {
    for (const key of ['not measured', 'NOT MEASURED', 'Not Measured']) {
      const meta = metadataFromReading({ name: 'One', ports: 1, z0: 50, freqHz: [1, 2], s: { S11: { re: [0, 0], im: [0, 0] } }, meta: { [key]: 'S11' } });
      expect(parseUnmeasuredCells(meta).size, key).toBe(0);
    }
  });

  it('prevents network.meta from overwriting or injecting "Not measured"', () => {
    const partialMeta = metadataFromReading(
      makeValid2PortNetwork({
        meta: { 'Not measured': 'Nothing missing' },
      }),
    );
    expect(partialMeta['Not measured']).toBe('S12, S22');

    const fullMeta = metadataFromReading(
      makeValid2PortNetwork({
        s: {
          S11: { re: [0.1, 0.2], im: [0, 0] },
          S12: { re: [0.1, 0.2], im: [0, 0] },
          S21: { re: [0.8, 0.7], im: [0, 0] },
          S22: { re: [0.1, 0.2], im: [0, 0] },
        },
        meta: { 'Not measured': 'Fake cell' },
      }),
    );
    expect(fullMeta['Not measured']).toBeUndefined();
    expect(Object.hasOwn(fullMeta, 'Not measured')).toBe(false);
  });
});
