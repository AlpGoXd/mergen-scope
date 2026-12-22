import type { DeviceContext, DeviceDefinition, DeviceReading, DeviceSession, FormSchema, FormValues, PluginDefinition, PluginTrace } from '../../types/plugin';
import { MAX_PLUGIN_TRACE_POINTS } from '../../domain/plugin-reading';
import { measureOverTime } from './measure-over-time';

const NAME = 'Simulated Oscilloscope';
const CHANNEL_COUNT = 2;
const MAX_RECORD_LENGTH = MAX_PLUGIN_TRACE_POINTS / CHANNEL_COUNT;
const SIGNAL_HZ = 1000;
const PANEL = {
  sampleRate: { kind: 'frequency', title: 'Sample rate', help: 'Samples per second.', defaultValue: 1e6, min: 10e3, max: 1e9 },
  recordLength: { kind: 'number', title: 'Record length', help: 'Samples per channel in one reading. Capture time is record length divided by sample rate.', defaultValue: 2048, min: 2, max: MAX_RECORD_LENGTH, integer: true },
  trigger: { kind: 'number', title: 'Trigger position', help: 'Where time zero sits in the capture: 0 % is the left edge, 50 % the middle, 100 % the right edge.', unit: '%', defaultValue: 50, min: 0, max: 100 },
  waveform: { kind: 'choice', title: 'Waveform', help: 'Shape of the simulated signal.', defaultValue: 'Sine', options: ['Sine', 'Square', 'PRBS'] },
  amplitude: { kind: 'number', title: 'Amplitude', help: 'Peak level of the signal.', unit: 'V', defaultValue: 1, min: 0, max: 10 },
  noise: { kind: 'number', title: 'Noise', help: 'Level of the random noise added to the signal.', unit: 'V', defaultValue: 0.01, min: 0, max: 1, step: 0.01 },
} satisfies FormSchema;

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
          const trigger = Number(settings['trigger'] ?? PANEL.trigger.defaultValue);
          if (!PANEL.waveform.options.includes(waveform) || !Number.isFinite(amplitude) || !Number.isFinite(noise)
            || !(trigger >= 0 && trigger <= 100)) {
            throw new Error('Invalid waveform, amplitude, noise or trigger position.');
          }
          const step = 1 / sampleRate;
          // As on a real scope, time zero is the trigger: a rising edge of channel 1.
          const triggerAt = Math.min(recordLength - 1, Math.round(recordLength * trigger / 100));
          const start = triggerAt === 0 ? 0 : -triggerAt * step;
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
          return measureOverTime(ctx, {
            points: recordLength,
            durationMs: 1000 * recordLength / sampleRate,
            endX: start + (recordLength - 1) * step,
            progressText: 'Capturing',
            acquire,
            reading,
          });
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
