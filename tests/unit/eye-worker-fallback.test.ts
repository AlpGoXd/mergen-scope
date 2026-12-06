import { afterEach, expect, it, vi } from 'vitest';
import { createInstance } from '../../src/domain/analysis/instances';
import type { InstanceResult } from '../../src/domain/analysis/instances';
import { eyeResultOf } from '../../src/hooks/use-analysis-cache';
import { buildEyeInWorker } from '../../src/stores/eye-worker';
import { eyeSignal } from './eye-signal';
import { makeTestTrace } from './helpers';

const { makeWorker } = vi.hoisted(() => ({ makeWorker: vi.fn<() => Worker>() }));
vi.mock('../../src/stores/eye.worker?worker&inline', () => ({
  default: class {
    constructor() { return makeWorker(); }
  },
}));

afterEach(() => {
  vi.useRealTimers();
  makeWorker.mockReset();
});

function build() {
  const { time, value } = eyeSignal({ symbols: 512, noiseV: 0.02 });
  const trace = makeTestTrace({
    domain: 'time', units: { x: 's', y: 'V' },
    data: Array.from(time, (freq, i) => ({ freq, amp: value[i] ?? NaN })),
  });
  const card = createInstance('eye', 'eye-diagram', { traceId: trace.id }, {
    timing: 'manual', bitLengthPs: 100, clock: 'constant',
  });
  if (!card) throw new Error('Missing Eye card');
  const complete = vi.fn<(result: InstanceResult) => void>();
  const stop = buildEyeInWorker(card, { traces: [trace], traceOutputKeys: ['tie'] }, complete);
  return { complete, stop };
}

function expectSynchronousEye(complete: ReturnType<typeof build>['complete']) {
  expect(complete).toHaveBeenCalledOnce();
  const result = complete.mock.calls[0]?.[0];
  if (!result) throw new Error('Missing synchronous result');
  expect(eyeResultOf(result)?.fold).toBeTruthy();
  const output = result.outputs?.find(item => item.type === 'trace' && item.key === 'tie');
  expect(output?.type === 'trace' && output.trace.data.length).toBeGreaterThan(0);
}

it('builds the eye synchronously if the Worker constructor throws', () => {
  makeWorker.mockImplementation(() => { throw new Error('Worker blocked'); });
  expectSynchronousEye(build().complete);
});

it.each(['error', 'messageerror', 'timeout', 'cancel'] as const)('handles worker %s after transferring sample buffers', mode => {
  vi.useFakeTimers();
  const worker = {
    onerror: (_error: ErrorEvent) => {},
    onmessageerror: (_error: MessageEvent) => {},
    terminate: vi.fn(),
    postMessage: vi.fn((data: unknown, transfer: Transferable[]) => {
      structuredClone(data, { transfer });
    }),
  };
  makeWorker.mockReturnValue(worker as unknown as Worker);
  const { complete, stop } = build();
  expect(worker.postMessage).toHaveBeenCalledOnce();
  expect(complete).not.toHaveBeenCalled();
  if (mode === 'error') worker.onerror({ preventDefault: vi.fn() } as unknown as ErrorEvent);
  if (mode === 'messageerror') worker.onmessageerror(new MessageEvent('messageerror'));
  if (mode === 'cancel') stop();
  vi.runAllTimers();
  expect(worker.terminate).toHaveBeenCalledOnce();
  if (mode === 'cancel') expect(complete).not.toHaveBeenCalled();
  else expectSynchronousEye(complete);
});
