import './live-mark.css';

export type LiveState = 'live' | 'paused';

const HINT: Record<LiveState, string> = {
  live: 'Live: updates with every reading',
  paused: 'Paused: shows the last reading',
};

/**
 * Says that data comes from a connected device. The tile keeps its size and always shows; the word is dropped
 * where there is no room. Live is a filled tile with a broadcast sign and Paused an outlined one with two bars,
 * so the two never differ by colour alone.
 */
export function LiveMark({ state, compact = false }: { state: LiveState; compact?: boolean }) {
  const word = state === 'live' ? 'Live' : 'Paused';
  return (
    <span className={`live-mark live-mark--${state}`} role="img" aria-label={word} title={HINT[state]}>
      <svg className="live-mark__tile" width="18" height="16" viewBox="0 0 18 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
        {state === 'live' ? (
          <>
            <circle cx="9" cy="8" r="2" fill="currentColor" stroke="none" />
            <path d="M5.4 4.2a5.4 5.4 0 0 0 0 7.6M12.6 4.2a5.4 5.4 0 0 1 0 7.6" />
          </>
        ) : <path d="M7 5v6M11 5v6" strokeWidth="2" />}
      </svg>
      {compact ? null : <span className="live-mark__word t-caption">{word}</span>}
    </span>
  );
}
