import type { DeviceContext, DeviceReading } from '../../types/plugin';

/** Shorter readings appear at once. */
const LIVE_READING_MS = 300;
const UPDATE_MS = 100;

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new Error('Reading aborted.'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}

/** Take as long as the real instrument would. A slow reading is drawn while its points come in. */
export async function measureOverTime(ctx: DeviceContext<null>, signal: AbortSignal, options: {
  readonly points: number;
  readonly durationMs: number;
  /** The last x of the finished reading. */
  readonly endX: number;
  readonly progressText: string;
  /** Measure points [from, to). */
  readonly acquire: (from: number, to: number) => void;
  /** The reading with its first `count` points. */
  readonly reading: (count: number) => DeviceReading;
}): Promise<DeviceReading> {
  const { points, durationMs, endX, progressText, acquire, reading } = options;
  if (durationMs < LIVE_READING_MS) {
    if (durationMs > 0) await wait(durationMs, signal);
    acquire(0, points);
    return reading(points);
  }
  const startedAt = Date.now();
  let measured = 0;
  while (measured < points) {
    await wait(UPDATE_MS, signal);
    const due = Math.max(measured, Math.min(points, Math.ceil(points * (Date.now() - startedAt) / durationMs)));
    acquire(measured, due);
    measured = due;
    if (measured >= 2 && measured < points) {
      ctx.setProgress(measured / points, progressText);
      ctx.setPartialReading(reading(measured), endX);
    }
  }
  return reading(points);
}
