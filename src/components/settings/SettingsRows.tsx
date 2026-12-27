import type { ReactNode } from 'react';

export function SettingsRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ss-row">
      <span className="ss-label t-label">{label}</span>
      <div className="ss-control">{children}</div>
    </div>
  );
}

export function SegmentRow<T extends string>({ label, value, options, onChange, caption, wrap, action }: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
  caption?: string;
  wrap?: boolean;
  action?: ReactNode;
}) {
  return (
    <SettingsRow label={label}>
      <div className={wrap ? 'ss-seg ss-seg-wrap' : 'ss-seg'} role="group" aria-label={label}>
        {options.map(([id, name]) => (
          <button className="t-label" key={id} type="button" aria-pressed={id === value} onClick={() => onChange(id)}>
            {name}
          </button>
        ))}
      </div>
      {caption && <p className="ss-caption t-caption">{caption}</p>}
      {action}
    </SettingsRow>
  );
}
