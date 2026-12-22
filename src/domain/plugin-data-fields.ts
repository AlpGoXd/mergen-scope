/** Extract validation errors without trusting getters or a thrown proxy. */
export function pluginValidationError(error: unknown, fallback: string): string {
  if (typeof error !== 'object' || error === null) return fallback;
  try {
    const message = dataField(error, 'message');
    return typeof message === 'string' && message ? message : fallback;
  } catch {
    return fallback;
  }
}

/** Read an own data property without invoking an accessor. */
export function dataField(value: object, key: PropertyKey): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor) return undefined;
  if (!Object.hasOwn(descriptor, 'value')) throw new Error('Plugin data cannot contain accessors.');
  return descriptor.value as unknown;
}

/** Make a shallow record with own data only. Callers bound and validate nested fields. */
export function dataRecord(value: unknown, maxKeys = 100): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return undefined;
  const keys = Object.keys(value);
  if (keys.length > maxKeys) throw new Error('Plugin data has too many fields.');
  const clean = Object.create(null) as Record<string, unknown>;
  for (const key of keys) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      throw new Error('Plugin data contains a reserved key.');
    }
    clean[key] = dataField(value, key);
  }
  return clean;
}

export function dataArrayLength(value: unknown): number | undefined {
  if (!Array.isArray(value)) return undefined;
  const length = dataField(value, 'length');
  return typeof length === 'number' && Number.isSafeInteger(length) && length >= 0 ? length : undefined;
}

/** Read a dense list within its operation's bound without consulting custom iterators. */
export function dataList(value: unknown, max: number): unknown[] | undefined {
  const length = dataArrayLength(value);
  if (length === undefined || length > max || !Array.isArray(value)) return undefined;
  const list: unknown[] = [];
  for (let i = 0; i < length; i += 1) {
    if (!Object.hasOwn(value, i)) return undefined;
    list.push(dataField(value, i));
  }
  return list;
}

/** Instantiated before running plugin code. Check brands and the actual backing buffer. */
export function makeTypedArrayInspector() {
  const { apply } = Reflect;
  const { getOwnPropertyDescriptor, getPrototypeOf } = Object;
  const isView = ArrayBuffer.isView;
  const typedArrayProto = getPrototypeOf(Uint8Array.prototype) as object;
  const buffer = getOwnPropertyDescriptor(typedArrayProto, 'buffer')?.get;
  const getLength = getOwnPropertyDescriptor(typedArrayProto, 'length')?.get;
  const getTag = getOwnPropertyDescriptor(typedArrayProto, Symbol.toStringTag)?.get;
  const checkBuffer = getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')?.get;
  const validateView = Uint8Array.prototype.values;
  const prototypes = {
    Uint8Array: Uint8Array.prototype,
    Float32Array: Float32Array.prototype,
    Float64Array: Float64Array.prototype,
  };

  return (value: unknown) => {
    if (!isView(value) || !buffer || !getLength || !getTag || !checkBuffer) return undefined;
    const tag: unknown = apply(getTag, value, []);
    if (tag !== 'Float32Array' && tag !== 'Float64Array' && tag !== 'Uint8Array') return undefined;
    if (getPrototypeOf(value) !== prototypes[tag]) return undefined;
    try {
      // Throws for SharedArrayBuffer, detached buffers and out-of-bounds resizable views.
      apply(checkBuffer, apply(buffer, value, []), []);
      apply(validateView, value, []);
    } catch {
      return undefined;
    }
    const length = apply(getLength, value, []) as number;
    return { tag, length, bytes: length * (tag === 'Float32Array' ? 4 : tag === 'Float64Array' ? 8 : 1) };
  };
}

export const inspectPluginTypedArray = makeTypedArrayInspector();
