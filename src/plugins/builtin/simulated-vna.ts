// ============================================================================
// Mergen Scope — Built-in Simulated VNA Plugin
// ============================================================================
// React-free, deterministic per-session PRNG (no Math.random), no mutable
// module-level state. Models a 3-pole Butterworth bandpass filter around 1 GHz.
// ============================================================================

import type {
  DeviceContext,
  DeviceDefinition,
  DeviceReading,
  DeviceSession,
  FormSchema,
  FormValues,
  PluginComplexArray,
  PluginDefinition,
  ReadOptions,
} from '../../types/plugin';
import { measureOverTime } from './measure-over-time';

export interface SimulatedVnaOptions {
  readonly seed?: number;
  /** Fixed sweep duration, instead of the Sweep time setting. */
  readonly sweepMs?: number;
}

const DEFAULT_SWEEP_SECONDS = 0.1;
const MAX_SWEEP_SECONDS = 60;

const SIMULATED_VNA_PANEL: FormSchema = {
  start: {
    kind: 'frequency',
    title: 'Start',
    help: 'First frequency of the sweep.',
    defaultValue: 800e6,
    min: 1e3,
    max: 6e9,
  },
  stop: {
    kind: 'frequency',
    title: 'Stop',
    help: 'Last frequency of the sweep.',
    defaultValue: 1200e6,
    min: 1e3,
    max: 6e9,
  },
  points: {
    kind: 'choice',
    title: 'Points',
    help: 'Measured frequencies per sweep. More points show more detail but take longer to draw.',
    options: ['101', '201', '401', '1001'],
    defaultValue: '201',
  },
  measure: {
    kind: 'choice',
    title: 'Measure',
    help: 'S11 + S21 measures one direction. All also measures S12 and S22.',
    options: ['S11 + S21', 'All'],
    defaultValue: 'All',
  },
  sweepTime: {
    kind: 'number',
    title: 'Sweep time',
    help: 'Time for one sweep. Slow sweeps are drawn while they are measured.',
    unit: 's',
    defaultValue: DEFAULT_SWEEP_SECONDS,
    min: 0.1,
    max: MAX_SWEEP_SECONDS,
  },
  noise: {
    kind: 'number',
    title: 'Noise floor',
    help: 'Level of the simulated noise.',
    unit: 'dB',
    defaultValue: -70,
    min: -120,
    max: -40,
    integer: true,
  },
  drift: {
    kind: 'boolean',
    title: 'Drift',
    help: 'Let the filter shift slowly with the simulated temperature.',
    defaultValue: true,
  },
  restart: {
    kind: 'action',
    title: 'Restart drift',
    help: 'Move the filter and the temperature back to where they started.',
  },
  temperature: {
    kind: 'readout',
    title: 'Temperature',
    unit: '\u00b0C',
    help: 'Simulated instrument temperature; the drift follows it.',
  },
  sweeps: {
    kind: 'readout',
    title: 'Sweeps',
    help: 'Sweeps taken since connecting.',
  },
};

const LOADED_Q = 10;
const PASSBAND_SCALE = 0.97;
const LINE_DELAY_SECONDS = 1.5e-9;
const CENTER_FREQ_HZ = 1e9;
const DRIFT_FRACTION = 0.01;
const DRIFT_PERIOD_SWEEPS = 50;
const AMBIENT_C = 23;
// 1 % centre drift corresponds to this temperature swing in the model.
const DRIFT_TEMPERATURE_SWING_C = 1.5;

function driftPhase(step: number): number {
  return Math.sin((2 * Math.PI * step) / DRIFT_PERIOD_SWEEPS);
}

function temperatureAt(phase: number): number {
  return Math.round((AMBIENT_C + DRIFT_TEMPERATURE_SWING_C * phase) * 10) / 10;
}

function mulberry32(initialSeed: number): () => number {
  let state = initialSeed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function nextGaussian(rand: () => number): number {
  let u1 = rand();
  while (u1 <= 0) {
    u1 = rand();
  }
  const u2 = rand();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/** Create the Simulated VNA device definition with optional seed and sweep duration overrides. */
export function createSimulatedVnaDevice(options?: SimulatedVnaOptions): DeviceDefinition {
  const seed = options?.seed ?? 1;

  return {
    id: 'simulated-vna',
    name: 'Simulated VNA',
    note: 'Synthetic data, no hardware',
    transport: { kind: 'none' },
    panel: SIMULATED_VNA_PANEL,
    readTimeoutMs: 90_000,
    async connect(ctx: DeviceContext<null>): Promise<DeviceSession> {
      let driftStep = 0;
      let currentF0 = CENTER_FREQ_HZ;
      let temperature = temperatureAt(0);
      let sweeps = 0;
      const rand = mulberry32(seed);
      ctx.log('Connected to Simulated VNA.');
      // Optional call keeps the plugin usable on hosts without readouts.
      const publish = () => ctx.setReadouts?.({ temperature, sweeps });

      return {
        async identify() {
          publish();
          return {
            model: 'Simulated VNA',
            firmware: '1.0',
            serialNumber: 'SIM-001',
          };
        },

        check(settings: FormValues): string | null {
          const start = Number(settings['start']);
          const stop = Number(settings['stop']);
          if (!Number.isFinite(start) || start <= 0) {
            return 'Start frequency must be positive.';
          }
          if (!Number.isFinite(stop) || stop <= start) {
            return 'Stop frequency must be greater than start frequency.';
          }
          return null;
        },

        async action(id: string): Promise<void> {
          if (id === 'restart') {
            driftStep = 0;
            currentF0 = CENTER_FREQ_HZ;
            temperature = temperatureAt(0);
            publish();
          }
        },

        async read(settings: FormValues, { signal }: ReadOptions): Promise<DeviceReading> {
          if (ctx.signal.aborted) {
            throw new Error('Sweep aborted.');
          }

          const rawStart = settings['start'] ?? 800e6;
          const rawStop = settings['stop'] ?? 1200e6;
          const rawPoints = settings['points'] ?? '201';
          const rawMeasure = settings['measure'] ?? 'All';
          const rawNoise = settings['noise'];
          const driftEnabled = settings['drift'] !== false;

          const start = typeof rawStart === 'number' ? rawStart : Number(rawStart);
          const stop = typeof rawStop === 'number' ? rawStop : Number(rawStop);
          if (!Number.isFinite(start) || start <= 0) {
            throw new Error('Start frequency must be positive.');
          }
          if (!Number.isFinite(stop) || stop <= start) {
            throw new Error('Stop frequency must be greater than start frequency.');
          }

          const parsedPoints = Number.parseInt(String(rawPoints), 10);
          const pointCount = Number.isInteger(parsedPoints) && parsedPoints >= 2 ? parsedPoints : 201;
          const measure = rawMeasure === 'S11 + S21' ? 'S11 + S21' : 'All';
          const noiseDb = typeof rawNoise === 'number' && Number.isFinite(rawNoise) ? rawNoise : -70;
          const noiseSigma = Math.pow(10, noiseDb / 20);

          const sweepSeconds = Number(settings['sweepTime'] ?? DEFAULT_SWEEP_SECONDS);
          if (!(sweepSeconds >= 0 && sweepSeconds <= MAX_SWEEP_SECONDS)) throw new Error('Invalid sweep time.');

          // The drift moves on only when the sweep finishes, so a cancelled one leaves no trace.
          const phase = driftEnabled ? driftPhase(driftStep) : null;
          const f0 = phase === null ? currentF0 : CENTER_FREQ_HZ * (1 + DRIFT_FRACTION * phase);
          const sweepTemperature = phase === null ? temperature : temperatureAt(phase);

          const freqHz: number[] = [];
          const s11Re: number[] = [];
          const s11Im: number[] = [];
          const s21Re: number[] = [];
          const s21Im: number[] = [];
          const s12Re: number[] = [];
          const s12Im: number[] = [];
          const s22Re: number[] = [];
          const s22Im: number[] = [];

          const acquire = (from: number, to: number) => {
            for (let i = from; i < to; i++) {
              const f = start + ((stop - start) * i) / (pointCount - 1);
              freqHz.push(f);

              const x = LOADED_Q * (f / f0 - f0 / f);
              const bRe = 1 - 2 * x * x;
              const bIm = 2 * x - x * x * x;
              const bMag2 = bRe * bRe + bIm * bIm;

              // 1 / B
              const invBRe = bRe / bMag2;
              const invBIm = -bIm / bMag2;

              // (j*x)^3 / B = (-j * x^3) / B
              const x3 = x * x * x;
              const s3DivBRe = (-x3 * bIm) / bMag2;
              const s3DivBIm = (-x3 * bRe) / bMag2;

              // Line delay factor exp(-j * 2 * pi * f * tau)
              const theta = -2 * Math.PI * f * LINE_DELAY_SECONDS;
              const cosT = Math.cos(theta);
              const sinT = Math.sin(theta);

              const baseS21Re = PASSBAND_SCALE * (invBRe * cosT - invBIm * sinT);
              const baseS21Im = PASSBAND_SCALE * (invBRe * sinT + invBIm * cosT);
              const baseS11Re = PASSBAND_SCALE * (s3DivBRe * cosT - s3DivBIm * sinT);
              const baseS11Im = PASSBAND_SCALE * (s3DivBRe * sinT + s3DivBIm * cosT);

              s11Re.push(baseS11Re + noiseSigma * nextGaussian(rand));
              s11Im.push(baseS11Im + noiseSigma * nextGaussian(rand));
              s21Re.push(baseS21Re + noiseSigma * nextGaussian(rand));
              s21Im.push(baseS21Im + noiseSigma * nextGaussian(rand));

              if (measure === 'All') {
                s12Re.push(baseS21Re + noiseSigma * nextGaussian(rand));
                s12Im.push(baseS21Im + noiseSigma * nextGaussian(rand));
                s22Re.push(baseS11Re + noiseSigma * nextGaussian(rand));
                s22Im.push(baseS11Im + noiseSigma * nextGaussian(rand));
              }
            }
          };

          const reading = (count: number): DeviceReading => {
            const cut = (re: readonly number[], im: readonly number[]): PluginComplexArray => ({ re: re.slice(0, count), im: im.slice(0, count) });
            const oneWay = { S11: cut(s11Re, s11Im), S21: cut(s21Re, s21Im) };
            return {
              kind: 'network',
              network: {
                name: 'Simulated VNA',
                ports: 2,
                z0: 50,
                freqHz: freqHz.slice(0, count),
                s: measure === 'All' ? { ...oneWay, S12: cut(s12Re, s12Im), S22: cut(s22Re, s22Im) } : oneWay,
                meta: {
                  Source: 'Simulated VNA (synthetic filter model)',
                  Simulated: 'true',
                  'Temperature (\u00b0C)': sweepTemperature,
                },
              },
            };
          };

          const finished = await measureOverTime(ctx, signal, {
            points: pointCount,
            durationMs: options?.sweepMs ?? 1000 * sweepSeconds,
            endX: stop,
            progressText: 'Sweeping',
            acquire,
            reading,
          });
          currentF0 = f0;
          temperature = sweepTemperature;
          if (phase !== null) driftStep += 1;
          sweeps += 1;
          publish();
          return finished;
        },

        async close(): Promise<void> {
          ctx.log('Disconnected Simulated VNA.');
        },
      };
    },
  };
}

/** Create the Simulated VNA plugin definition. */
export function createSimulatedVnaPlugin(options?: SimulatedVnaOptions): PluginDefinition {
  return {
    id: 'builtin-simulated-vna',
    name: 'Simulated VNA',
    version: '1.0.0',
    apiVersion: 1,
    author: 'Mergen Scope',
    description: 'Synthetic two-port filter for demos and testing.',
    contributes: {
      devices: [createSimulatedVnaDevice(options)],
    },
  };
}

export const simulatedVnaPlugin: PluginDefinition = createSimulatedVnaPlugin();
