import type { DeviceContext, DeviceDefinition, DeviceReading, DeviceSession, FormSchema, FormValues, PluginDefinition, PluginTrace } from '../../types/plugin';
import { MAX_PLUGIN_TRACE_POINTS } from '../../domain/plugin-reading';

const NAME = 'Simulated Oscilloscope';
const CHANNEL_COUNT = 2;
const MAX_RECORD_LENGTH = MAX_PLUGIN_TRACE_POINTS / CHANNEL_COUNT;
const SIGNAL_HZ = 1000;
const PANEL = {
  sampleRate: { kind: 'frequency', title: 'Sample rate', help: 'Samples per second.', defaultValue: 1e6, min: 10e3, max: 1e9 },
  recordLength: { kind: 'number', title: 'Record length', help: 'Samples per channel in one reading.', defaultValue: 2048, min: 2, max: MAX_RECORD_LENGTH, integer: true },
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
          const x = { start: 0, step: 1 / sampleRate };
          const phaseStep = 2 * Math.PI * SIGNAL_HZ / sampleRate;
          const samplesPerBit = Math.max(2, Math.round(sampleRate / (8 * SIGNAL_HZ)));
          const traces: PluginTrace[] = [];
          const acquisitionMs = recordLength >= 65_536 ? Math.min(600, 1000 * recordLength / sampleRate) : 0;
          for (let channel = 1; channel <= CHANNEL_COUNT; channel += 1) {
            if (acquisitionMs > 0) {
              ctx.setProgress((channel - 1) / CHANNEL_COUNT, 'Acquiring waveform');
              await new Promise<void>((resolve) => setTimeout(resolve, acquisitionMs / CHANNEL_COUNT));
              ctx.signal.throwIfAborted();
            }
            const y = new Float32Array(recordLength);
            const phase = (channel - 1) * Math.PI / 2;
            // PRBS7, with a different nonzero starting state for each channel.
            let prbs = ((seed + channel) & 0x7f) || 1;
            for (let i = 0; i < y.length; i += 1) {
              let signal: number;
              if (waveform === 'PRBS') {
                if (i % samplesPerBit === 0) prbs = ((prbs << 1) | (((prbs >> 6) ^ (prbs >> 5)) & 1)) & 0x7f;
                signal = prbs & 1 ? 1 : -1;
              } else {
                const sine = Math.sin(phase + i * phaseStep);
                signal = waveform === 'Square' ? (sine >= 0 ? 1 : -1) : sine;
              }
              noiseState = (Math.imul(noiseState, 1664525) + 1013904223) >>> 0;
              y[i] = amplitude * signal + noise * (2 * noiseState / 2 ** 32 - 1);
            }
            traces.push({ id: `ch${channel}`, name: `Channel ${channel}`, domain: 'time', x, y, yUnit: 'V' });
          }
          return {
            kind: 'traces', name: NAME, traces,
            meta: { 'Sample rate': `${sampleRate} Hz`, Waveform: waveform },
          };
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
