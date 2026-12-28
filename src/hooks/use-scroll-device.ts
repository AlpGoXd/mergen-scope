import { useEffect, useState } from 'react';
import { scrollDevice } from '../domain/chart/wheel-gesture';

/** The device of the last scroll, so hints can use its words. A mouse until something says otherwise. */
export function useScrollDevice(): 'mouse' | 'trackpad' {
  const [device, setDevice] = useState<'mouse' | 'trackpad'>('mouse');
  useEffect(() => {
    const wheel = (event: WheelEvent) => {
      const next = scrollDevice(event);
      if (next) setDevice(next);
    };
    window.addEventListener('wheel', wheel, { passive: true, capture: true });
    return () => window.removeEventListener('wheel', wheel, true);
  }, []);
  return device;
}
