import type { EqualizerResponsePoint } from '../../domain/analysis/equalizer';
import { formatShortFreq, formatSignedDb } from '../../domain/analysis/equalizer';

interface EqualizerResponsePlotProps {
  readonly response: readonly EqualizerResponsePoint[];
  readonly nyquistHz: number;
  readonly nyquistGainDb: number;
}

const WIDTH = 280;
const HEIGHT = 80;
const PAD_LEFT = 28;
const PAD_RIGHT = 8;
const PAD_TOP = 8;
const PAD_BOTTOM = 16;

export function EqualizerResponsePlot({
  response,
  nyquistHz,
  nyquistGainDb,
}: EqualizerResponsePlotProps) {
  if (response.length < 2) {
    return (
      <div className="an-eq-response">
        <div className="an-eq-hint">Response unavailable until settings are valid.</div>
      </div>
    );
  }

  const first = response[0];
  const last = response[response.length - 1];
  const fMin = Math.max(1, first?.freqHz ?? 1);
  const fMax = Math.max(fMin * 10, last?.freqHz ?? fMin * 10);
  const logMin = Math.log10(fMin);
  const logMax = Math.log10(fMax);

  let minDb = Infinity;
  let maxDb = -Infinity;
  for (const pt of response) {
    if (Number.isFinite(pt.magDb)) {
      if (pt.magDb < minDb) minDb = pt.magDb;
      if (pt.magDb > maxDb) maxDb = pt.magDb;
    }
  }
  if (!Number.isFinite(minDb) || !Number.isFinite(maxDb)) {
    minDb = -10;
    maxDb = 10;
  }
  const yLow = Math.floor(Math.min(minDb, 0) / 5) * 5 - 2;
  const yHigh = Math.ceil(Math.max(maxDb, 0) / 5) * 5 + 2;
  const ySpan = Math.max(10, yHigh - yLow);

  const plotW = WIDTH - PAD_LEFT - PAD_RIGHT;
  const plotH = HEIGHT - PAD_TOP - PAD_BOTTOM;

  const xOf = (f: number) => {
    const lf = Math.log10(Math.max(fMin, f));
    return PAD_LEFT + ((lf - logMin) / (logMax - logMin)) * plotW;
  };
  const yOf = (db: number) => PAD_TOP + ((yHigh - db) / ySpan) * plotH;

  const pathD = response
    .map((pt, i) => {
      const clamped = Math.max(yLow, Math.min(yHigh, pt.magDb));
      const x = xOf(pt.freqHz).toFixed(1);
      const y = yOf(clamped).toFixed(1);
      return `${i === 0 ? 'M' : 'L'}${x},${y}`;
    })
    .join(' ');

  const nyquistX = xOf(nyquistHz);
  const yZero = yOf(0);
  const yMid = yOf((yLow + yHigh) / 2);

  // Decade grid ticks
  const decades: number[] = [];
  const startDec = Math.ceil(logMin);
  const endDec = Math.floor(logMax);
  for (let d = startDec; d <= endDec; d++) {
    decades.push(10 ** d);
  }

  return (
    <div className="an-eq-response" data-testid="equalizer-response-plot">
      <svg
        className="an-eq-response__svg"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={`Combined equalizer response, Nyquist ${formatShortFreq(nyquistHz)} ${formatSignedDb(nyquistGainDb)}`}
      >
        {/* Horizontal grid lines (dashed 3 3) */}
        <line
          x1={PAD_LEFT} y1={PAD_TOP} x2={WIDTH - PAD_RIGHT} y2={PAD_TOP}
          stroke="var(--border)" strokeWidth="1" strokeDasharray="3 3"
        />
        <line
          x1={PAD_LEFT} y1={yMid} x2={WIDTH - PAD_RIGHT} y2={yMid}
          stroke="var(--border)" strokeWidth="1" strokeDasharray="3 3"
        />
        <line
          x1={PAD_LEFT} y1={HEIGHT - PAD_BOTTOM} x2={WIDTH - PAD_RIGHT} y2={HEIGHT - PAD_BOTTOM}
          stroke="var(--border)" strokeWidth="1" strokeDasharray="3 3"
        />
        {yZero >= PAD_TOP && yZero <= HEIGHT - PAD_BOTTOM && (
          <line
            x1={PAD_LEFT} y1={yZero} x2={WIDTH - PAD_RIGHT} y2={yZero}
            stroke="var(--border-strong)" strokeWidth="1" strokeDasharray="3 3"
          />
        )}

        {/* Vertical log-frequency grid lines (dashed 3 3) */}
        {decades.map(freq => {
          const x = xOf(freq);
          return (
            <line
              key={freq}
              x1={x} y1={PAD_TOP} x2={x} y2={HEIGHT - PAD_BOTTOM}
              stroke="var(--border)" strokeWidth="1" strokeDasharray="3 3"
            />
          );
        })}

        {/* Nyquist reference line (dashed 6 4) */}
        <line
          x1={nyquistX} y1={PAD_TOP} x2={nyquistX} y2={HEIGHT - PAD_BOTTOM}
          stroke="var(--analysis-ink)" strokeWidth="1" strokeDasharray="6 4"
          data-testid="equalizer-nyquist-line"
        />

        {/* Combined |H(f)| trace (never dashed) */}
        <path
          d={pathD}
          fill="none"
          stroke="var(--analysis-ink)"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />

        {/* Minimal axis labels */}
        <text x={PAD_LEFT - 3} y={PAD_TOP + 4} textAnchor="end" fontSize="9" fill="var(--text-muted)">
          {Math.round(yHigh)}
        </text>
        <text x={PAD_LEFT - 3} y={HEIGHT - PAD_BOTTOM} textAnchor="end" fontSize="9" fill="var(--text-muted)">
          {Math.round(yLow)}
        </text>
        <text x={PAD_LEFT} y={HEIGHT - 3} textAnchor="start" fontSize="9" fill="var(--text-muted)">
          {formatShortFreq(fMin)}
        </text>
        <text x={WIDTH - PAD_RIGHT} y={HEIGHT - 3} textAnchor="end" fontSize="9" fill="var(--text-muted)">
          {formatShortFreq(fMax)}
        </text>
      </svg>
      <div className="an-eq-response__caption" data-testid="equalizer-nyquist-readout">
        Nyquist {formatShortFreq(nyquistHz)}: {formatSignedDb(nyquistGainDb)}
      </div>
    </div>
  );
}
