/**
 * Pure bounded history for immutable before/after mementos.
 *
 * The byte figure is a conservative retained-history estimate, not a heap
 * measurement. It accounts only for retained entry graphs (never a separate
 * current-state root), and counts shared object identities once.
 *
 * The step just recorded, undone or redone is always kept, even when it alone
 * exceeds maxBytes, so it can be reversed: its data was live a moment before.
 * Other steps are trimmed to fit, so at most one such step is ever retained.
 */

export interface TransactionHistoryLimits {
  readonly maxEntries: number;
  readonly maxBytes: number;
}

export const DEFAULT_TRANSACTION_HISTORY_LIMITS: Readonly<TransactionHistoryLimits> = {
  maxEntries: 50,
  maxBytes: 128 * 1024 * 1024,
};

export interface TransactionHistoryEntry<T> {
  readonly before: T;
  readonly after: T;
}

interface LiveGraphSummary {
  readonly objects: ReadonlySet<object>;
  readonly strings: ReadonlySet<string>;
  readonly bytes: number;
  sharedWithAnotherBucket: boolean;
}

/** A large array in a memento. An array of plain number records (samples) is summarized only when a check needs its identities. */
interface LiveBucket {
  readonly root: object;
  /** Property names shared by every record, or null when the array holds anything else. */
  readonly recordKeys: readonly string[] | null;
  full: LiveGraphSummary | null;
  /** Lookups answered by walking the records; after a few, building the set is cheaper. */
  scans: number;
}

type LiveGraphCache = WeakMap<object, LiveBucket>;

const RECORD_KEYS_MAX = 8;
const BUCKET_SCANS_MAX = 8;

/** The property names of an array whose items are all plain records with the same number properties, else null. */
function numberRecordKeys(items: readonly unknown[]): readonly string[] | null {
  const first = items[0];
  if (first === null || typeof first !== 'object') return null;
  const keys = Object.keys(first);
  if (keys.length === 0 || keys.length > RECORD_KEYS_MAX) return null;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item === null || typeof item !== 'object' || Object.getPrototypeOf(item) !== Object.prototype) return null;
    let count = 0;
    for (const key in item) {
      if (key !== keys[count] || typeof (item as Record<string, unknown>)[key] !== 'number') return null;
      count += 1;
    }
    if (count !== keys.length || Object.getOwnPropertySymbols(item).length > 0) return null;
  }
  return keys;
}

function fullSummary(bucket: LiveBucket, cache: LiveGraphCache): LiveGraphSummary {
  bucket.full ??= summarizeGraph(bucket.root, getElementOwnerMap(cache));
  return bucket.full;
}

function bucketHas(bucket: LiveBucket, value: object, cache: LiveGraphCache): boolean {
  if (value === bucket.root) return true;
  const keys = bucket.recordKeys;
  if (keys && !bucket.full) {
    // Only a record of the same shape can be one of the samples.
    if (Array.isArray(value)) return false;
    let count = 0;
    for (const key in value) {
      if (key !== keys[count]) return false;
      count += 1;
    }
    if (count !== keys.length) return false;
    if (bucket.scans < BUCKET_SCANS_MAX) {
      bucket.scans += 1;
      return (bucket.root as readonly unknown[]).includes(value);
    }
  }
  return fullSummary(bucket, cache).objects.has(value);
}

const bucketOwnersByCache = new WeakMap<LiveGraphCache, WeakMap<object, LiveGraphSummary>>();

function getElementOwnerMap(cache: LiveGraphCache): WeakMap<object, LiveGraphSummary> {
  let map = bucketOwnersByCache.get(cache);
  if (!map) {
    map = new WeakMap();
    bucketOwnersByCache.set(cache, map);
  }
  return map;
}

function getBucket(value: readonly unknown[], cache: LiveGraphCache): LiveBucket {
  let bucket = cache.get(value);
  if (!bucket) {
    bucket = { root: value, recordKeys: numberRecordKeys(value), full: null, scans: 0 };
    if (!bucket.recordKeys) fullSummary(bucket, cache);
    cache.set(value, bucket);
  }
  return bucket;
}

function hasAnyOverlap(small: ReadonlySet<object>, large: ReadonlySet<object>): boolean {
  if (small.size === 0 || large.size === 0) return false;
  const [iter, lookup] = small.size <= large.size ? [small, large] : [large, small];
  for (const obj of iter) {
    if (lookup.has(obj)) return true;
  }
  return false;
}

export interface TransactionHistory<T> {
  /** Oldest to newest; undo consumes from the end. */
  readonly past: readonly TransactionHistoryEntry<T>[];
  /** Nearest redo first; pruning removes farthest redo actions from the end. */
  readonly future: readonly TransactionHistoryEntry<T>[];
  readonly limits: Readonly<TransactionHistoryLimits>;
  /** Weak, history-owned summaries for large immutable arrays in live mementos. */
  readonly liveGraphCache: LiveGraphCache;
}

export interface RecordTransactionResult<T> {
  readonly history: TransactionHistory<T>;
  readonly outcome: 'recorded' | 'noop';
  readonly prunedPast: number;
  readonly prunedFuture: number;
  readonly retainedBytes: number;
}

export interface HistoryMoveResult<T> {
  readonly history: TransactionHistory<T>;
  /** Restored memento, undefined when there was no action to move. */
  readonly state: T | undefined;
  readonly changed: boolean;
  readonly prunedPast: number;
  readonly prunedFuture: number;
  readonly retainedBytes: number;
  readonly outcome: 'unchanged' | 'moved' | 'moved-pruned';
}

const ENTRY_OVERHEAD_BYTES = 64;
const PROPERTY_OR_SLOT_BYTES = 16;
const NUMBER_BYTES = 8;
const STRING_CODE_UNIT_BYTES = 2;

function checkedLimits(limits: Partial<TransactionHistoryLimits> = {}): Readonly<TransactionHistoryLimits> {
  const result = { ...DEFAULT_TRANSACTION_HISTORY_LIMITS, ...limits };
  if (!Number.isSafeInteger(result.maxEntries) || result.maxEntries < 1) {
    throw new RangeError('maxEntries must be a positive safe integer');
  }
  if (!Number.isSafeInteger(result.maxBytes) || result.maxBytes < 1) {
    throw new RangeError('maxBytes must be a positive safe integer');
  }
  return Object.freeze(result);
}

export function createTransactionHistory<T>(
  limits: Partial<TransactionHistoryLimits> = {},
): TransactionHistory<T> {
  return { past: [], future: [], limits: checkedLimits(limits), liveGraphCache: new WeakMap() };
}

type WorkItem = { readonly kind: 'value'; readonly value: unknown };
interface LiveGraph {
  readonly objects: ReadonlySet<object>;
  readonly strings: ReadonlySet<string>;
  readonly buckets: readonly LiveBucket[];
}

const CACHED_ARRAY_MIN_LENGTH = 1_024;

/**
 * Estimate bytes retained by entry records and their reachable object graphs,
 * excluding every object reachable from `liveState`. This is an estimate of
 * history-only retention, not real heap use: values reachable from live state
 * remain available to the application and are not charged to history.
 * Each entry has 64 bytes of overhead plus two 16-byte reference slots. Each
 * object/array adds 64 bytes and 16 bytes per own property/slot. Primitive
 * numeric values add 8 bytes, and string values add 2 bytes per UTF-16 code
 * unit. Object identities, including cycles and shared subgraphs, count once.
 */
export function estimateRetainedHistoryBytes<T>(
  past: readonly TransactionHistoryEntry<T>[],
  future: readonly TransactionHistoryEntry<T>[] = [],
  liveState?: unknown,
): number {
  const cache: LiveGraphCache = new WeakMap();
  return estimateWithExcluded(past, future, collectLiveGraph(liveState, cache), cache);
}

function estimateWithExcluded<T>(
  past: readonly TransactionHistoryEntry<T>[],
  future: readonly TransactionHistoryEntry<T>[],
  excluded: LiveGraph,
  cache: LiveGraphCache,
): number {
  const seen = new Set<object>();
  const countedBuckets: LiveBucket[] = [];
  const seenEntries = new Set<TransactionHistoryEntry<T>>();
  const stack: WorkItem[] = [];
  let bytes = 0;

  const alreadySeen = (obj: object): boolean =>
    seen.has(obj) || countedBuckets.some(bucket => bucketHas(bucket, obj, cache));

  // Entry objects are internal retained records and are counted explicitly.
  for (const entry of [...past, ...future]) {
    if (seenEntries.has(entry)) continue;
    seenEntries.add(entry);
    bytes += ENTRY_OVERHEAD_BYTES + 2 * PROPERTY_OR_SLOT_BYTES;
    stack.push({ kind: 'value', value: entry.before }, { kind: 'value', value: entry.after });
  }

  while (stack.length) {
    const item = stack.pop()!;
    const value = item.value;
    if (typeof value === 'string') {
      if (!containsString(excluded, value)) bytes += value.length * STRING_CODE_UNIT_BYTES;
    } else if (typeof value === 'number') {
      bytes += NUMBER_BYTES;
    } else if (typeof value === 'bigint') {
      // BigInts have no fixed width; this digit-based estimate is deliberately
      // conservative for their printable magnitude.
      bytes += value.toString().length * STRING_CODE_UNIT_BYTES;
    } else if (value !== null && typeof value === 'object') {
      if (containsObject(excluded, value, cache)) continue;
      if (alreadySeen(value)) continue;

      if (Array.isArray(value) && value.length >= CACHED_ARRAY_MIN_LENGTH) {
        const bucket = getBucket(value, cache);
        const summary = fullSummary(bucket, cache);
        // Shared samples are found while summarizing, so every bucket this one is compared with needs its summary.
        for (const other of excluded.buckets) fullSummary(other, cache);
        if (
          !summary.sharedWithAnotherBucket
          && summary.strings.size === 0
          && !hasAnyOverlap(excluded.objects, summary.objects)
          && !hasAnyOverlap(seen, summary.objects)
        ) {
          bytes += summary.bytes;
          countedBuckets.push(bucket);
          continue;
        }
      }

      seen.add(value);
      bytes += ENTRY_OVERHEAD_BYTES;

      if (ArrayBuffer.isView(value)) {
        bytes += value.byteLength;
      } else if (Array.isArray(value)) {
        bytes += value.length * PROPERTY_OR_SLOT_BYTES;
        for (let i = 0; i < value.length; i++) {
          stack.push({ kind: 'value', value: value[i] });
        }
      } else {
        for (const key of Reflect.ownKeys(value)) {
          const descriptor = Object.getOwnPropertyDescriptor(value, key);
          if (!descriptor) continue;
          bytes += PROPERTY_OR_SLOT_BYTES;
          if ('value' in descriptor) stack.push({ kind: 'value', value: descriptor.value });
        }
      }
    }
  }

  return bytes;
}

function containsObject(graph: LiveGraph, value: object, cache: LiveGraphCache): boolean {
  return graph.objects.has(value) || graph.buckets.some(bucket => bucketHas(bucket, value, cache));
}

function containsString(graph: LiveGraph, value: string): boolean {
  return graph.strings.has(value) || graph.buckets.some(bucket => bucket.full?.strings.has(value));
}

/** Mark live identities and reuse separate cached buckets for large arrays. */
function collectLiveGraph(root: unknown, cache: LiveGraphCache): LiveGraph {
  const reachable = new Set<object>();
  const strings = new Set<string>();
  const buckets: LiveBucket[] = [];
  const stack: unknown[] = [root];
  while (stack.length) {
    const value = stack.pop();
    if (typeof value === 'string') {
      strings.add(value);
      continue;
    }
    if (value === null || typeof value !== 'object' || containsObject({ objects: reachable, strings, buckets }, value, cache)) continue;
    if (Array.isArray(value) && value.length >= CACHED_ARRAY_MIN_LENGTH) {
      buckets.push(getBucket(value, cache));
      continue;
    }
    reachable.add(value);
    if (ArrayBuffer.isView(value)) continue;
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const child = value[i];
        if ((child !== null && typeof child === 'object' && !reachable.has(child)) || typeof child === 'string') stack.push(child);
      }
      continue;
    }
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !('value' in descriptor)) continue;
      const child = descriptor.value;
      if ((child !== null && typeof child === 'object' && !reachable.has(child)) || typeof child === 'string') stack.push(child);
    }
  }
  return { objects: reachable, strings, buckets };
}

/**
 * Traverse a cold large array once. The summary can reference its key (and
 * descendants); WeakMap ephemeron semantics still allow the entire graph to
 * be collected once no other reachable root holds the array.
 */
function summarizeGraph(
  root: object,
  elementOwner: WeakMap<object, LiveGraphSummary>,
): LiveGraphSummary {
  const objects = new Set<object>();
  const strings = new Set<string>();
  const summary: {
    readonly objects: Set<object>;
    readonly strings: Set<string>;
    bytes: number;
    sharedWithAnotherBucket: boolean;
  } = { objects, strings, bytes: 0, sharedWithAnotherBucket: false };

  const trackOwner = (obj: object) => {
    const existing = elementOwner.get(obj);
    if (existing && existing !== summary) {
      existing.sharedWithAnotherBucket = true;
      summary.sharedWithAnotherBucket = true;
    } else {
      elementOwner.set(obj, summary);
    }
  };

  let bytes = 0;
  const stack: unknown[] = [root];
  while (stack.length) {
    const value = stack.pop();
    if (typeof value === 'string') {
      strings.add(value);
      bytes += value.length * STRING_CODE_UNIT_BYTES;
      continue;
    }
    if (typeof value === 'number') {
      bytes += NUMBER_BYTES;
      continue;
    }
    if (typeof value === 'bigint') {
      bytes += value.toString().length * STRING_CODE_UNIT_BYTES;
      continue;
    }
    if (value === null || typeof value !== 'object' || objects.has(value)) continue;
    objects.add(value);
    if (value !== root) trackOwner(value);
    bytes += ENTRY_OVERHEAD_BYTES;
    if (ArrayBuffer.isView(value)) {
      bytes += value.byteLength;
    } else if (Array.isArray(value)) {
      bytes += value.length * PROPERTY_OR_SLOT_BYTES;
      for (let i = 0; i < value.length; i++) {
        const child = value[i];
        if (typeof child === 'number') {
          bytes += NUMBER_BYTES;
        } else if (typeof child === 'string') {
          strings.add(child);
          bytes += child.length * STRING_CODE_UNIT_BYTES;
        } else if (typeof child === 'bigint') {
          bytes += child.toString().length * STRING_CODE_UNIT_BYTES;
        } else if (child !== null && typeof child === 'object') {
          if (!Array.isArray(child)
            && Object.getPrototypeOf(child) === Object.prototype
            && Object.getOwnPropertySymbols(child).length === 0) {
            if (!objects.has(child)) {
              objects.add(child);
              trackOwner(child);
              bytes += ENTRY_OVERHEAD_BYTES;
              for (const key in child) {
                bytes += PROPERTY_OR_SLOT_BYTES;
                const nested = (child as Record<string, unknown>)[key];
                if (typeof nested === 'number') bytes += NUMBER_BYTES;
                else if (typeof nested === 'string') {
                  strings.add(nested);
                  bytes += nested.length * STRING_CODE_UNIT_BYTES;
                } else if (typeof nested === 'bigint') {
                  bytes += nested.toString().length * STRING_CODE_UNIT_BYTES;
                } else if (nested !== null && typeof nested === 'object') {
                  stack.push(nested);
                }
              }
            }
          } else {
            stack.push(child);
          }
        }
      }
    } else {
      for (const key of Reflect.ownKeys(value)) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor) continue;
        bytes += PROPERTY_OR_SLOT_BYTES;
        if (!('value' in descriptor)) continue;
        const child = descriptor.value;
        if (typeof child === 'number') bytes += NUMBER_BYTES;
        else if (typeof child === 'string') {
          strings.add(child);
          bytes += child.length * STRING_CODE_UNIT_BYTES;
        } else if (typeof child === 'bigint') {
          bytes += child.toString().length * STRING_CODE_UNIT_BYTES;
        } else if (child !== null && typeof child === 'object') {
          stack.push(child);
        }
      }
    }
  }
  summary.bytes = bytes;
  return summary;
}

function withinLimits<T>(
  past: readonly TransactionHistoryEntry<T>[],
  future: readonly TransactionHistoryEntry<T>[],
  excluded: LiveGraph,
  limits: Readonly<TransactionHistoryLimits>,
  cache: LiveGraphCache,
): { readonly ok: boolean; readonly bytes: number } {
  const bytes = estimateWithExcluded(past, future, excluded, cache);
  return { ok: past.length + future.length <= limits.maxEntries && bytes <= limits.maxBytes, bytes };
}

/** Find the smallest number of oldest past entries to remove that fits, never removing the newest `keep`. */
function fewestPastDrops<T>(
  past: readonly TransactionHistoryEntry<T>[],
  future: readonly TransactionHistoryEntry<T>[],
  excluded: LiveGraph,
  limits: Readonly<TransactionHistoryLimits>,
  cache: LiveGraphCache,
  keep: number,
): { readonly drops: number; readonly bytes: number } | null {
  let high = past.length - keep;
  const minCountDrop = Math.min(high, Math.max(0, past.length + future.length - limits.maxEntries));
  const firstCheck = withinLimits(minCountDrop > 0 ? past.slice(minCountDrop) : past, future, excluded, limits, cache);
  if (firstCheck.ok) return { drops: minCountDrop, bytes: firstCheck.bytes };
  let low = minCountDrop + 1;
  const fullDrop = withinLimits(past.slice(high), future, excluded, limits, cache);
  if (!fullDrop.ok) return null;
  let bestBytes = fullDrop.bytes;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const check = withinLimits(past.slice(middle), future, excluded, limits, cache);
    if (check.ok) {
      high = middle;
      bestBytes = check.bytes;
    } else {
      low = middle + 1;
    }
  }
  return { drops: low, bytes: bestBytes };
}

/** Remove the farthest redo entries (the tail), never removing the nearest `keep`. */
function fewestFutureTailDrops<T>(
  past: readonly TransactionHistoryEntry<T>[],
  future: readonly TransactionHistoryEntry<T>[],
  excluded: LiveGraph,
  limits: Readonly<TransactionHistoryLimits>,
  cache: LiveGraphCache,
  keep: number,
): { readonly drops: number; readonly bytes: number } | null {
  let high = future.length - keep;
  const minCountDrop = Math.min(high, Math.max(0, past.length + future.length - limits.maxEntries));
  const firstCheck = withinLimits(
    past,
    minCountDrop > 0 ? future.slice(0, future.length - minCountDrop) : future,
    excluded,
    limits,
    cache,
  );
  if (firstCheck.ok) return { drops: minCountDrop, bytes: firstCheck.bytes };
  let low = minCountDrop + 1;
  const fullDrop = withinLimits(past, future.slice(0, future.length - high), excluded, limits, cache);
  if (!fullDrop.ok) return null;
  let bestBytes = fullDrop.bytes;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const check = withinLimits(past, future.slice(0, future.length - middle), excluded, limits, cache);
    if (check.ok) {
      high = middle;
      bestBytes = check.bytes;
    } else {
      low = middle + 1;
    }
  }
  return { drops: low, bytes: bestBytes };
}

export function recordTransaction<T>(
  history: TransactionHistory<T>,
  before: T,
  after: T,
  semanticallyEqual: (before: T, after: T) => boolean,
): RecordTransactionResult<T> {
  const cache = history.liveGraphCache;
  if (semanticallyEqual(before, after)) {
    return {
      history,
      outcome: 'noop',
      prunedPast: 0,
      prunedFuture: 0,
      retainedBytes: estimateWithExcluded(history.past, history.future, collectLiveGraph(after, cache), cache),
    };
  }

  const newEntry: TransactionHistoryEntry<T> = { before, after };
  const excluded = collectLiveGraph(after, cache);
  let past = [...history.past, newEntry];
  const future: TransactionHistoryEntry<T>[] = [];
  let prunedPast = 0;
  const prunedFuture = history.future.length;
  let bytes: number;
  const fit = fewestPastDrops(past, future, excluded, history.limits, cache, 1);
  if (fit === null) {
    // The new entry alone is over the byte limit: keep just it.
    prunedPast = history.past.length;
    past = [newEntry];
    bytes = estimateWithExcluded(past, future, excluded, cache);
  } else {
    prunedPast = fit.drops;
    past = fit.drops > 0 ? past.slice(fit.drops) : past;
    bytes = fit.bytes;
  }

  return {
    history: { ...history, past, future },
    outcome: 'recorded',
    prunedPast,
    prunedFuture,
    retainedBytes: bytes,
  };
}

export function undoTransaction<T>(history: TransactionHistory<T>, currentState: T): HistoryMoveResult<T> {
  const cache = history.liveGraphCache;
  const entry = history.past[history.past.length - 1];
  if (!entry) return { history, state: undefined, changed: false, prunedPast: 0, prunedFuture: 0, retainedBytes: estimateWithExcluded(history.past, history.future, collectLiveGraph(currentState, cache), cache), outcome: 'unchanged' };
  const state = entry.before;
  const excluded = collectLiveGraph(state, cache);
  let past = history.past.slice(0, -1);
  let future = [entry, ...history.future];
  let prunedPast = 0;
  let prunedFuture = 0;
  let retainedBytes: number;
  const fit = fewestPastDrops(past, future, excluded, history.limits, cache, 0);
  if (fit !== null) {
    prunedPast = fit.drops;
    past = fit.drops > 0 ? past.slice(fit.drops) : past;
    retainedBytes = fit.bytes;
  } else {
    prunedPast = past.length;
    past = [];
    const futureFit = fewestFutureTailDrops(past, future, excluded, history.limits, cache, 1);
    if (futureFit !== null) {
      prunedFuture = futureFit.drops;
      future = futureFit.drops > 0 ? future.slice(0, future.length - futureFit.drops) : future;
      retainedBytes = futureFit.bytes;
    } else {
      prunedFuture = future.length - 1;
      future = [entry];
      retainedBytes = estimateWithExcluded(past, future, excluded, cache);
    }
  }
  return {
    history: { ...history, past, future },
    state,
    changed: true,
    prunedPast,
    prunedFuture,
    retainedBytes,
    outcome: prunedPast || prunedFuture ? 'moved-pruned' : 'moved',
  };
}

export function redoTransaction<T>(history: TransactionHistory<T>, currentState: T): HistoryMoveResult<T> {
  const cache = history.liveGraphCache;
  const entry = history.future[0];
  if (!entry) return { history, state: undefined, changed: false, prunedPast: 0, prunedFuture: 0, retainedBytes: estimateWithExcluded(history.past, history.future, collectLiveGraph(currentState, cache), cache), outcome: 'unchanged' };
  const state = entry.after;
  const excluded = collectLiveGraph(state, cache);
  let past = [...history.past, entry];
  let future = history.future.slice(1);
  let prunedPast = 0;
  let prunedFuture = 0;
  let retainedBytes: number;
  const fit = fewestPastDrops(past, future, excluded, history.limits, cache, 1);
  if (fit !== null) {
    prunedPast = fit.drops;
    past = fit.drops > 0 ? past.slice(fit.drops) : past;
    retainedBytes = fit.bytes;
  } else {
    prunedPast = history.past.length;
    past = [entry];
    const futureFit = fewestFutureTailDrops(past, future, excluded, history.limits, cache, 0);
    if (futureFit !== null) {
      prunedFuture = futureFit.drops;
      future = futureFit.drops > 0 ? future.slice(0, future.length - futureFit.drops) : future;
      retainedBytes = futureFit.bytes;
    } else {
      prunedFuture = future.length;
      future = [];
      retainedBytes = estimateWithExcluded(past, future, excluded, cache);
    }
  }
  return {
    history: { ...history, past, future },
    state,
    changed: true,
    prunedPast,
    prunedFuture,
    retainedBytes,
    outcome: prunedPast || prunedFuture ? 'moved-pruned' : 'moved',
  };
}
