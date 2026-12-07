import React from 'react';

export type ButtonVariant = 'neutral' | 'chip' | 'slate' | 'solid' | 'secondary' | 'armed';
/** React 19 passes `ref` as a prop; it reaches the <button> through the rest props. */
export interface BtnProps extends React.ComponentPropsWithRef<'button'> {
  active?: boolean; soft?: boolean; bold?: boolean;
  variant?: ButtonVariant; danger?: boolean; small?: boolean;
}
/** Shared button; legacy active/soft props remain supported during migration. */
export function Btn({ active, soft: _soft, bold, variant, danger, small, children, style, className = '', type = 'button', ...props }: BtnProps) {
  const role = variant ?? (active ? 'chip' : 'neutral');
  const classes = ['ui-btn', `ui-btn--${role}`, active && 'is-active', danger && role === 'solid' && 'is-danger', small && 'is-small', className].filter(Boolean).join(' ');
  const vars = { ...(bold ? { fontWeight: 'var(--fw-bold)' } : {}), ...style } as React.CSSProperties;
  return <button type={type} className={classes} style={vars} aria-pressed={role === 'chip' ? !!active : props['aria-pressed']} {...props}>{children}</button>;
}
