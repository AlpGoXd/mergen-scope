import type { DeviceContext, DeviceDefinition, DeviceReading, DeviceSession, FormSchema, FormValues, PluginDefinition, ReadOptions } from '../../types/plugin';
import { MAX_PLUGIN_TRACE_POINTS } from '../../domain/plugin-reading';
import { measureOverTime } from './measure-over-time';

const NAME = 'Simulated Spectrum Analyzer';
const CARRIER_HZ = 75e6;
const PANEL = {
  start: { kind: 'frequency', title: 'Start', help: 'First frequency of the sweep.', defaultValue: 50e6, min: 0, max: 6e9 },
  stop: { kind: 'frequency', title: 'Stop', help: 'Last frequency of the sweep.', defaultValue: 250e6, min: 0, max: 6e9 },
  points: { kind: 'number', title: 'Points', help: 'Measured frequencies per sweep.', defaultValue: 1001, min: 2, max: MAX_PLUGIN_TRACE_POINTS, integer: true },
  reference: { kind: 'number', title: 'Reference level', help: 'Highest level the analyzer shows. Stronger signals are cut off here.', unit: 'dBm', defaultValue: 0, min: -130, max: 30 },
  rbw: { kind: 'choice', title: 'RBW', help: 'Resolution bandwidth. Narrower separates close signals and lowers the noise.', defaultValue: '100 kHz', options: ['1 kHz', '10 kHz', '100 kHz', '1 MHz'] },
  sweepTime: { kind: 'number', title: 'Sweep time', help: 'Time for one sweep. Slow sweeps are drawn while they are measured.', unit: 's', defaultValue: 0.1, min: 0.1, max: 60 },
} satisfies FormSchema;

function check(settings: FormValues): string | null {
  const start = Number(settings['start']);
  const stop = Number(settings['stop']);
  const points = Number(settings['points']);
  if (!Number.isFinite(start) || !Number.isFinite(stop) || start < 0 || stop > PANEL.stop.max || stop <= start) {
    return 'Stop frequency must be greater than start frequency and within the tuning range.';
  }
  if (!Number.isInteger(points) || points < 2 || points > MAX_PLUGIN_TRACE_POINTS) {
    return 'Enter between 2 and 1,000,000 points.';
  }
  if ((stop - start) / (points - 1) < stop * Number.EPSILON) {
    return 'Widen the frequency span or use fewer points.';
  }
  return null;
}

export function createSimulatedSpectrumAnalyzerDevice(seed = 1): DeviceDefinition {
  return {
    id: 'simulated-spectrum-analyzer',
    name: NAME,
    note: 'Synthetic data, no hardware',
    transport: { kind: 'none' },
    panel: PANEL,
    readTimeoutMs: 90_000,
    async connect(ctx: DeviceContext<null>): Promise<DeviceSession> {
      let noiseState = seed >>> 0;
      ctx.log(`Connected to ${NAME}.`);
      return {
        identify: async () => ({ model: NAME, firmware: '1.0' }),
        check,
        async read(settings: FormValues, { signal }: ReadOptions): Promise<DeviceReading> {
          ctx.signal.throwIfAborted();
          const error = check(settings);
          if (error) throw new Error(error);
          const start = Number(settings['start']);
          const stop = Number(settings['stop']);
          const points = Number(settings['points']);
          const reference = Number(settings['reference']);
          const sweepTime = Number(settings['sweepTime'] ?? PANEL.sweepTime.defaultValue);
          let rbwChoice = String(settings['rbw']);
          if (!Number.isFinite(reference) || !PANEL.rbw.options.includes(rbwChoice)) throw new Error('Invalid reference level or RBW.');
          if (!(sweepTime >= 0 && sweepTime <= PANEL.sweepTime.max)) throw new Error('Invalid sweep time.');
          const bandwidth = (choice: string) => Number.parseInt(choice, 10) * (choice.endsWith('MHz') ? 1e6 : 1e3);
          const span = stop - start;
          if (bandwidth(rbwChoice) > span) {
            rbwChoice = [...PANEL.rbw.options].reverse().find((choice) => bandwidth(choice) <= span) ?? '1 kHz';
            if (rbwChoice !== settings['rbw']) ctx.setSettings({ rbw: rbwChoice });
          }
          const rbw = bandwidth(rbwChoice);
          const step = (stop - start) / (points - 1);
          const floor = -165 + 10 * Math.log10(rbw);
          const width = Math.max(rbw, step);
          const y = new Float32Array(points);
          return measureOverTime(ctx, signal, {
            points,
            durationMs: 1000 * sweepTime,
            endX: start + (points - 1) * step,
            progressText: 'Sweeping',
            acquire: (from, to) => {
              for (let i = from; i < to; i += 1) {
                const frequency = start + i * step;
                noiseState = (Math.imul(noiseState, 1664525) + 1013904223) >>> 0;
                const noise = floor + 6 * (noiseState / 2 ** 32 - 0.5);
                const carrier = -22 - 12 * ((frequency - CARRIER_HZ) / width) ** 2;
                const second = -49 - 12 * ((frequency - 2 * CARRIER_HZ) / width) ** 2;
                const third = -62 - 12 * ((frequency - 3 * CARRIER_HZ) / width) ** 2;
                y[i] = Math.min(reference, Math.max(noise, carrier, second, third));
              }
            },
            reading: (count) => ({
              kind: 'traces', name: NAME,
              traces: [{ id: 'spectrum', name: 'Spectrum', domain: 'frequency', x: { start, step }, y: y.subarray(0, count), yUnit: 'dBm' }],
              meta: { 'Resolution bandwidth': rbwChoice, 'Reference level': `${reference} dBm` },
            }),
          });
        },
        close: async () => ctx.log(`Disconnected ${NAME}.`),
      };
    },
  };
}

export const simulatedSpectrumAnalyzerPlugin: PluginDefinition = {
  id: 'builtin-simulated-spectrum-analyzer',
  name: NAME,
  version: '1.0.0',
  apiVersion: 1,
  author: 'Mergen Scope',
  description: 'Synthetic carrier, harmonics and noise for demos and testing.',
  contributes: { devices: [createSimulatedSpectrumAnalyzerDevice()] },
};
