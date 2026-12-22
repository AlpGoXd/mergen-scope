import type { DeviceContext, DeviceDefinition, DeviceReading, DeviceSession, FormSchema, FormValues, PluginDefinition, PluginTrace } from '../../types/plugin';
import { MAX_PLUGIN_TRACE_POINTS } from '../../domain/plugin-reading';

const NAME = 'Simulated Oscilloscope';
const CHANNEL_COUNT = 2;
const MAX_RECORD_LENGTH = MAX_PLUGIN_TRACE_POINTS / CHANNEL_COUNT;
const SIGNAL_HZ = 1000;
/** Shorter captures appear at once. */
const LIVE_CAPTURE_MS = 300;
const UPDATE_MS = 100;
const PANEL = {
  sampleRate: { kind: 'frequency', title: 'Sample rate', help: 'Samples per second.', defaultValue: 1e6, min: 10e3, max: 1e9 },
  recordLength: { kind: 'number', title: 'Record length', help: 'Samples per channel in one reading. Capture time is record length divided by sample rate, with the trigger (time zero) in the middle.', defaultValue: 2048, min: 2, max: MAX_RECORD_LENGTH, integer: true },
  waveform: { kind: 'choice', title: 'Waveform', help: 'Shape of the simulated signal.', defaultValue: 'Sine', options: ['Sine', 'Square', 'PRBS'] },
  amplitude: { kind: 'number', title: 'Amplitude', help: 'Peak level of the signal.', unit: 'V', defaultValue: 1, min: 0, max: 10 },
  noise: { kind: 'number', title: 'Noise', help: 'Level of the random noise added to the signal.', unit: 'V', defaultValue: 0.01, min: 0, max: 1, step: 0.01 },
} satisfies FormSchema;

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new Error('Capture cancelled.'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}

function check(settings: FormValues): string | null {
  const recordLength = Number(settings['recordLength']);
  const sampleRate = Number(settings['sampleRate']);
  if (!Number.isInteger(recordLength) || recordLength < 2 || recordLength > MAX_RECORD_LENGTH) {
    return 'Enter between 2 and 500,000 points per channel.';
  }
  if (!Number.isFinite(sampleRate) || sampleRate < PANEL.sampleRate.min || sampleRate > PANEL.sampleRate.max) {
    return 'Sample rate must be between 10 kHz and 1 GHz.';
  }
  return null;
}

export function createSimulatedOscilloscopeDevice(seed = 1): DeviceDefinition {
  return {
    id: 'simulated-oscilloscope',
    name: NAME,
    note: 'Synthetic data, no hardware',
    transport: { kind: 'none' },
    panel: PANEL,
    // The longest capture is 50 s: 500,000 samples at 10 kHz.
    readTimeoutMs: 120_000,
    async connect(ctx: DeviceContext<null>): Promise<DeviceSession> {
      let noiseState = seed >>> 0;
      ctx.log(`Connected to ${NAME}.`);
      return {
        identify: async () => ({ model: NAME, firmware: '1.0' }),
        check,
        async read(settings: FormValues): Promise<DeviceReading> {
          ctx.signal.throwIfAborted();
          const error = check(settings);
          if (error) throw new Error(error);
          const recordLength = Number(settings['recordLength']);
          const sampleRate = Number(settings['sampleRate']);
          const waveform = String(settings['waveform']);
          const amplitude = Number(settings['amplitude']);
          const noise = Number(settings['noise']);
          if (!PANEL.waveform.options.includes(waveform) || !Number.isFinite(amplitude) || !Number.isFinite(noise)) {
            throw new Error('Invalid waveform, amplitude or noise.');
          }
          const step = 1 / sampleRate;
          // As on a real scope, time zero is the trigger: a rising edge of channel 1 in the middle of the record.
          const triggerAt = Math.floor(recordLength / 2);
          const start = -triggerAt * step;
          const phaseStep = 2 * Math.PI * SIGNAL_HZ / sampleRate;
          const samplesPerBit = Math.max(2, Math.round(sampleRate / (8 * SIGNAL_HZ)));
          const channels = Array.from({ length: CHANNEL_COUNT }, (_, index) => ({
            y: new Float32Array(recordLength),
            phase: index * Math.PI / 2,
            // PRBS7, with a different nonzero starting state for each channel.
            prbs: ((seed + index + 1) & 0x7f) || 1,
          }));
          const acquire = (from: number, to: number) => {
            for (const channel of channels) {
              for (let i = from; i < to; i += 1) {
                let signal: number;
                if (waveform === 'PRBS') {
                  if ((i - triggerAt) % samplesPerBit === 0) channel.prbs = ((channel.prbs << 1) | (((channel.prbs >> 6) ^ (channel.prbs >> 5)) & 1)) & 0x7f;
                  signal = channel.prbs & 1 ? 1 : -1;
                } else {
                  const sine = Math.sin(channel.phase + (i - triggerAt) * phaseStep);
                  signal = waveform === 'Square' ? (sine >= 0 ? 1 : -1) : sine;
                }
                noiseState = (Math.imul(noiseState, 1664525) + 1013904223) >>> 0;
                channel.y[i] = amplitude * signal + noise * (2 * noiseState / 2 ** 32 - 1);
              }
            }
          };
          const reading = (length: number): DeviceReading => ({
            kind: 'traces', name: NAME,
            traces: channels.map((channel, index): PluginTrace => ({
              id: `ch${index + 1}`, name: `Channel ${index + 1}`, domain: 'time',
              x: { start, step }, y: channel.y.subarray(0, length), yUnit: 'V',
            })),
            meta: { 'Sample rate': `${sampleRate} Hz`, Waveform: waveform },
          });
          if (1000 * recordLength / sampleRate < LIVE_CAPTURE_MS) {
            acquire(0, recordLength);
            return reading(recordLength);
          }
          // A long capture takes as long as it would on a real scope and is drawn while it fills.
          const startedAt = Date.now();
          let measured = 0;
          while (measured < recordLength) {
            await wait(UPDATE_MS, ctx.signal);
            const due = Math.min(recordLength, Math.ceil((Date.now() - startedAt) * sampleRate / 1000));
            acquire(measured, due);
            measured = due;
            if (measured >= 2 && measured < recordLength) {
              ctx.setProgress(measured / recordLength, 'Capturing');
              ctx.setPartialReading(reading(measured), start + (recordLength - 1) * step);
            }
          }
          return reading(recordLength);
        },
        close: async () => ctx.log(`Disconnected ${NAME}.`),
      };
    },
  };
}

export const simulatedOscilloscopePlugin: PluginDefinition = {
  id: 'builtin-simulated-oscilloscope',
  name: NAME,
  version: '1.0.0',
  apiVersion: 1,
  author: 'Mergen Scope',
  description: 'Synthetic two-channel waveforms for demos and testing.',
  contributes: { devices: [createSimulatedOscilloscopeDevice()] },
};
