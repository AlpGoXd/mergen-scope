import { describe, expect, it } from 'vitest';
import {
  createTransactionHistory,
  estimateRetainedHistoryBytes,
  recordTransaction,
  redoTransaction,
  undoTransaction,
} from '../../src/domain/transaction-history';

const strictEqual = <T,>(a: T, b: T) => Object.is(a, b);

describe('bounded transaction history', () => {
  it('keeps immutable memento references through record, undo, and redo', () => {
    const samples = [1, 2, 3];
    const before = { files: [{ rawFileData: samples }] };
    const after = { files: [{ rawFileData: samples }], selected: 'trace-a' };
    const recorded = recordTransaction(createTransactionHistory(), before, after, strictEqual);

    expect(recorded.history.past[0]).toEqual({ before, after });
    expect(recorded.history.past[0]?.before).toBe(before);
    expect(recorded.history.past[0]?.after.files[0]?.rawFileData).toBe(samples);
    const undone = undoTransaction(recorded.history, after);
    expect(undone.state).toBe(before);
    expect(undone.history.future[0]?.after).toBe(after);
    const redone = redoTransaction(undone.history, before);
    expect(redone.state).toBe(after);
    expect(redone.history.past[0]?.before).toBe(before);
  });

  it('counts cycles and shared object identities once', () => {
    const shared = { label: 'ab' }; // 64 + (16 property + 4 string) = 84 bytes
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic; // 64 + 16 = 80 bytes
    const entries = [
      { before: shared, after: shared },
      { before: cyclic, after: cyclic },
    ];
    // Two entry records at 96 bytes each, plus each unique graph once.
    expect(estimateRetainedHistoryBytes(entries)).toBe(2 * 96 + 84 + 80);
  });

  it('excludes a shared large sample graph from a tiny edit history entry', () => {
    const samples = Array.from({ length: 20_000 }, (_, index) => index);
    const before = { label: 'before', samples };
    const after = { label: 'after', samples };
    const history = createTransactionHistory({ maxBytes: 2_000 });
    const result = recordTransaction(history, before, after, () => false);

    expect(result.outcome).toBe('recorded');
    expect(result.history.past).toHaveLength(1);
    expect(result.retainedBytes).toBeLessThan(2_000);
    expect(result.history.liveGraphCache.has(samples)).toBe(true);
  });

  it('reuses a live sample summary and accounts for a replaced sample array', () => {
    const shared = Array.from({ length: 1_500 }, (_, index) => ({ freq: index, amp: index / 3 }));
    const before = { label: 'before', samples: shared };
    const after = { label: 'after', samples: shared };
    const first = recordTransaction(createTransactionHistory(), before, after, () => false);
    const warmHistory = first.history;
    const cache = warmHistory.liveGraphCache;
    const nextState = { label: 'next', samples: shared };
    const second = recordTransaction(warmHistory, after, nextState, () => false);

    expect(second.history.liveGraphCache).toBe(cache);
    expect(cache.has(shared)).toBe(true);

    const replacement = Array.from({ length: 1_500 }, (_, index) => ({ freq: index, amp: index / 5 }));
    const imported = { label: 'imported', samples: replacement };
    const changed = recordTransaction(second.history, nextState, imported, () => false);
    expect(cache.has(replacement)).toBe(true);
    expect(changed.retainedBytes).toBeGreaterThan(second.retainedBytes);
  });

  it('excludes live array descendants and their strings across changed wrappers', () => {
    const sharedChild = { rawText: 'shared-source' };
    const samples = Array.from({ length: 1_024 }, (_, index) =>
      index === 0 ? sharedChild : { rawText: `sample-${index}` },
    );
    const before = { wrapper: { child: sharedChild, rawText: 'sample-1' }, samples };
    const after = { wrapper: { label: 'new' }, samples };
    const result = recordTransaction(createTransactionHistory(), before, after, () => false);
    expect(result.retainedBytes).toBe(96 + 64 + 2 * 16 + 64 + 2 * 16);
    expect(undoTransaction(result.history, after).retainedBytes)
      .toBe(estimateRetainedHistoryBytes([], result.history.past, before));
  });

  it('keeps the step just redone, even when its old graph is over the byte limit', () => {
    const before = { samples: Array.from({ length: 2_000 }, (_, index) => index) };
    const after = { label: 'small' };
    const initial = createTransactionHistory({ maxBytes: 100_000 });
    const recorded = recordTransaction(initial, before, after, () => false);
    const undone = undoTransaction(recorded.history, after);
    const limited = { ...undone.history, limits: { maxEntries: 50, maxBytes: 1_000 } };
    const redone = redoTransaction(limited, before);
    expect(redone.state).toBe(after);
    expect(redone.outcome).toBe('moved');
    expect(redone.history.past).toHaveLength(1);
    expect(redone.retainedBytes).toBeGreaterThan(1_000);
    expect(undoTransaction(redone.history, after).state).toBe(before);
  });

  it('excludes identical live raw-source strings across changed wrapper objects', () => {
    const rawText = 'x'.repeat(250_000);
    const before = { file: { rawText, label: 'old' } };
    const after = { file: { rawText, label: 'new' } };
    const result = recordTransaction(createTransactionHistory({ maxBytes: 1_000 }), before, after, () => false);

    expect(result.outcome).toBe('recorded');
    expect(result.history.past).toHaveLength(1);
    expect(result.retainedBytes).toBeLessThan(1_000);
  });

  it('counts an old-only raw-source string when it differs from the live source', () => {
    const before = { file: { rawText: 'old-source-'.repeat(250), label: 'old' } };
    const after = { file: { rawText: 'new-source', label: 'new' } };
    const result = recordTransaction(createTransactionHistory({ maxBytes: 1_000 }), before, after, () => false);

    expect(result.outcome).toBe('recorded');
    expect(result.history.past).toHaveLength(1);
    expect(result.retainedBytes).toBeGreaterThan(1_000);
  });

  it('reaccounts as undo and redo change which data graph is live', () => {
    const oldSamples = Array.from({ length: 2_000 }, (_, index) => index);
    const newSamples = [7, 8, 9];
    const before = { label: 'old', samples: oldSamples };
    const after = { label: 'new', samples: newSamples };
    const recorded = recordTransaction(createTransactionHistory(), before, after, () => false);
    const bytesWithNewLive = estimateRetainedHistoryBytes(recorded.history.past, recorded.history.future, after);

    const undone = undoTransaction(recorded.history, after);
    expect(undone.state).toBe(before);
    expect(undone.outcome).toBe('moved');
    expect(undone.retainedBytes).toBeLessThan(bytesWithNewLive);

    const redone = redoTransaction(undone.history, before);
    expect(redone.state).toBe(after);
    expect(redone.outcome).toBe('moved');
    expect(redone.retainedBytes).toBe(bytesWithNewLive);
  });

  it('keeps the redo of the step just undone, even over the byte limit, until a new action', () => {
    const before = { label: 'small' };
    const after = { samples: Array.from({ length: 2_000 }, (_, index) => index) };
    const recorded = recordTransaction(createTransactionHistory({ maxBytes: 1_000 }), before, after, () => false);
    expect(recorded.outcome).toBe('recorded');

    const undone = undoTransaction(recorded.history, after);
    expect(undone.state).toBe(before);
    expect(undone.outcome).toBe('moved');
    expect(undone.history.future).toHaveLength(1);
    expect(undone.retainedBytes).toBeGreaterThan(1_000);
    expect(redoTransaction(undone.history, before).state).toBe(after);
  });

  it('prunes the oldest past entries at the exact entry-count limit', () => {
    let history = createTransactionHistory<string>({ maxEntries: 2, maxBytes: 10_000 });
    let result = recordTransaction(history, 's0', 's1', strictEqual);
    history = result.history;
    result = recordTransaction(history, 's1', 's2', strictEqual);
    history = result.history;
    result = recordTransaction(history, 's2', 's3', strictEqual);

    expect(result.outcome).toBe('recorded');
    expect(result.prunedPast).toBe(1);
    expect(result.history.past.map(entry => [entry.before, entry.after])).toEqual([['s1', 's2'], ['s2', 's3']]);
  });

  it('prunes oldest entries when the retained-byte limit is crossed', () => {
    // When the live root advances, the former live after string becomes retained.
    let history = createTransactionHistory<string>({ maxEntries: 50, maxBytes: 208 });
    history = recordTransaction(history, 'a', 'b', strictEqual).history; // 98 bytes
    history = recordTransaction(history, 'c', 'd', strictEqual).history; // 198 bytes
    const result = recordTransaction(history, 'e', 'f', strictEqual); // would be 298 bytes

    expect(result.outcome).toBe('recorded');
    expect(result.prunedPast).toBe(1);
    expect(result.retainedBytes).toBe(198);
    expect(result.history.past.map(entry => entry.before)).toEqual(['c', 'e']);
  });

  it('keeps an oversized newest action undoable and drops the older entries', () => {
    const history = recordTransaction(createTransactionHistory<string>(), 'a', 'b', strictEqual).history;
    const limited = { ...history, limits: { maxEntries: 50, maxBytes: 100 } };
    const result = recordTransaction(limited, 'x'.repeat(10), 'y'.repeat(100), strictEqual);

    expect(result.outcome).toBe('recorded');
    expect(result.history.past).toHaveLength(1);
    expect(result.prunedPast).toBe(1);
    expect(undoTransaction(result.history, 'y'.repeat(100)).state).toBe('x'.repeat(10));
  });

  it('holds at most one oversized entry across repeated large removals, and a later edit drops it', () => {
    const big = (tag: number) => Array.from({ length: 2_000 }, (_, i) => tag + i);
    const a = big(1);
    const b = big(2);
    const both = { files: [a, b] };
    const onlyB = { files: [b] };
    const none = { files: [] as number[][] };
    let history = createTransactionHistory<{ files: number[][] }>({ maxBytes: 1_000 });
    history = recordTransaction(history, both, onlyB, strictEqual).history;
    expect(history.past).toHaveLength(1);
    const second = recordTransaction(history, onlyB, none, strictEqual);
    expect(second.history.past.map(entry => entry.before)).toEqual([onlyB]);
    expect(estimateRetainedHistoryBytes(second.history.past, [], none)).toBe(second.retainedBytes);
    // An ordinary edit afterwards frees the removed data.
    const third = recordTransaction(second.history, none, { files: [] }, () => false);
    expect(third.history.past.map(entry => entry.before)).toEqual([none]);
    expect(third.retainedBytes).toBeLessThan(1_000);
  });

  it('preserves redo on a semantic no-op and clears redo on a new action', () => {
    let history = recordTransaction(createTransactionHistory<number>(), 0, 1, Object.is).history;
    history = undoTransaction(history, 1).history;
    expect(history.future).toHaveLength(1);

    const noop = recordTransaction(history, 0, 0, (a, b) => a === b);
    expect(noop.outcome).toBe('noop');
    expect(noop.history).toBe(history);
    expect(noop.history.future).toHaveLength(1);

    const committed = recordTransaction(history, 0, 2, Object.is);
    expect(committed.outcome).toBe('recorded');
    expect(committed.history.future).toHaveLength(0);
  });

  it('reuses cached byte counts across repeated large replaced DataPoint arrays without drifting from exact accounting', () => {
    let history = createTransactionHistory<{ readonly step: number; readonly data: readonly { readonly freq: number; readonly amp: number }[] }>({
      maxEntries: 50,
      maxBytes: 128 * 1024 * 1024,
    });
    const makePoints = (step: number) => Array.from({ length: 2_000 }, (_, i) => ({ freq: i * 1e-12, amp: step + i * 1e-3 }));
    let current = { step: 0, data: makePoints(0) };
    let lastBytes = 0;
    for (let step = 1; step <= 12; step++) {
      const next = { step, data: makePoints(step) };
      const res = recordTransaction(history, current, next, strictEqual);
      expect(res.outcome).toBe('recorded');
      history = res.history;
      current = next;
      lastBytes = res.retainedBytes;
    }
    const freshExact = estimateRetainedHistoryBytes(history.past, history.future, current);
    expect(lastBytes).toBe(freshExact);
  });

  it('charges sample arrays exactly as walking every object would', () => {
    // Plain reference: visit each object once, skip what the live state still holds.
    const walk = (roots: readonly unknown[], skip: ReadonlySet<object>) => {
      const seen = new Set<object>();
      let bytes = 0;
      const visit = (value: unknown): void => {
        if (typeof value === 'number') bytes += 8;
        else if (typeof value === 'object' && value !== null && !skip.has(value) && !seen.has(value)) {
          seen.add(value);
          const children = Object.values(value);
          bytes += 64 + children.length * 16;
          children.forEach(visit);
        }
      };
      roots.forEach(visit);
      return { bytes, seen };
    };
    const samples = (length: number, scale: number) => Array.from({ length }, (_, k) => ({ freq: k, amp: k * scale }));
    const a = samples(1_200, 1);
    const b = samples(1_500, 2);
    const xy = Array.from({ length: 1_100 }, (_, k) => ({ x: k, y: 1 }));
    const pool = [a, b, xy, a.slice(0, 1_050), [...b, a[3]], b.concat(b.slice(0, 9)), a.slice(5, 30)];
    let seed = 3;
    const pick = <T,>(items: readonly T[]) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return items[seed % items.length]; };
    for (let run = 0; run < 60; run++) {
      const states = Array.from({ length: 5 }, () => ({ one: pick(pool), two: { three: pick(pool), lone: { freq: 1, amp: 2 } }, point: pick(pool)?.[4] }));
      let history = createTransactionHistory<(typeof states)[number]>({ maxBytes: 1e8 });
      const cost = (live: unknown) => {
        const entries = [...history.past, ...history.future];
        return entries.length * 96 + walk(entries.flatMap((entry) => [entry.before, entry.after]), walk([live], new Set()).seen).bytes;
      };
      for (let k = 1; k < states.length; k++) {
        const result = recordTransaction(history, states[k - 1]!, states[k]!, () => false);
        history = result.history;
        expect(result.retainedBytes).toBe(cost(states[k]));
      }
      const undone = undoTransaction(history, states[4]!);
      history = undone.history;
      expect(undone.retainedBytes).toBe(cost(undone.state));
    }
  });
});
