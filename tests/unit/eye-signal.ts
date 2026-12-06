const UI = 1e-10;
const OFFSET_UI = 0.31;
const RAMP_UI = 0.16;

interface SignalOptions {
  readonly symbols?: number;
  readonly samplesPerUI?: number;
  readonly pam4?: boolean;
  readonly levels?: readonly number[];
  readonly noiseV?: number;
  readonly jitterUI?: number;
  readonly fallDelayUI?: number;
  readonly wanderUI?: number;
  readonly wanderPeriodUI?: number;
  readonly ffe?: number;
  readonly lowPassUI?: number;
  readonly irregular?: boolean;
  readonly dcV?: number;
}

export function gaussianNoise(seed: number) {
  let state = seed;
  const uniform = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state + 0.5) / 2 ** 32;
  };
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
}

export function eyeSignal(options: SignalOptions = {}) {
  const symbols = options.symbols ?? 1024;
  const samplesPerUI = options.samplesPerUI ?? 32;
  const noise = gaussianNoise(0x37ac);
  const jitter = gaussianNoise(0x521c);
  let prbs = 0x7f;
  let symbolState = 0x8a9c37e1;
  function bit() {
    const output = (prbs >> 6) & 1;
    prbs = ((prbs << 1) | (output ^ ((prbs >> 5) & 1))) & 0x7f;
    return output;
  }

  const boundaries = new Float64Array(symbols + 1);
  const targets = new Float64Array(symbols + 1);
  let previousSymbol = -0.5;
  for (let i = 0; i < targets.length; i++) {
    symbolState = (Math.imul(symbolState, 1664525) + 1013904223) >>> 0;
    const levels = options.levels;
    const symbol = levels ? levels[Math.floor(symbolState / 2 ** 32 * levels.length)] ?? -0.5
      : options.pam4 ? (2 * bit() + bit()) / 3 - 0.5 : bit() - 0.5;
    targets[i] = symbol + (options.ffe ?? 0) * (symbol - previousSymbol);
    boundaries[i] = OFFSET_UI + i + (symbol < previousSymbol ? options.fallDelayUI ?? 0 : 0)
      + (options.jitterUI ? options.jitterUI * jitter() : 0)
      + (options.wanderUI ?? 0) * Math.sin(2 * Math.PI * i / (options.wanderPeriodUI ?? 16_384));
    previousSymbol = symbol;
  }

  const time = new Float64Array(Math.ceil(symbols * samplesPerUI));
  const value = new Float64Array(time.length);
  let next = 0;
  let filtered = -0.5;
  let previousTime = 0;
  for (let i = 0; i < time.length; i++) {
    const t = (i + (options.irregular ? 0.29 * Math.sin(i * 1.75) : 0)) / samplesPerUI;
    time[i] = t * UI;
    while (t > (boundaries[next] ?? Infinity) + RAMP_UI / 2) next++;
    const blend = Math.max(0, Math.min(1, (t - (boundaries[next] ?? Infinity)) / RAMP_UI + 0.5));
    const from = targets[next - 1] ?? -0.5;
    const to = targets[next] ?? from;
    const ideal = from + blend * (to - from);
    const alpha = options.lowPassUI ? -Math.expm1(-(t - previousTime) / options.lowPassUI) : 1;
    filtered += alpha * (ideal - filtered);
    value[i] = filtered + (options.noiseV ? options.noiseV * noise() : 0) + (options.dcV ?? 0);
    previousTime = t;
  }
  return { time, value, uiS: UI, offsetS: OFFSET_UI * UI, rampS: RAMP_UI * UI };
}
