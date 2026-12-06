import type { CtlePreset, CtlePresetId } from './types';

export const USB_GEN1_CTLE_SOURCE =
  'USB 3.2 Specification Rev. 1.1 (June 2022), §6.8.2.1, Equation 13 and Figure 6-27.';

export const USB_GEN2_CTLE_SOURCE =
  'USB 3.2 Specification Rev. 1.1 (June 2022), §6.8.2.2.1, Equation 14 and Figure 6-28.';

function makeGen2Preset(dcDb: number): CtlePreset {
  const aacDb = 3;
  const adcLinear = 10 ** (dcDb / 20);
  const aacLinear = 10 ** (aacDb / 20);
  const fp1Hz = 1.5e9;
  const fp2Hz = 5e9;
  // Equation 14: H(s) = A_ac·ωp2 · (s + (A_dc/A_ac)·ωp1) / ((s + ωp1)(s + ωp2))
  // Equivalent Equation 13 zero: fz = (A_dc / A_ac) · fp1.
  const fzHz = (adcLinear / aacLinear) * fp1Hz;
  const suffix = Math.abs(dcDb);
  const signLabel = dcDb === 0 ? '0 dB' : `−${suffix} dB`;
  return {
    id: `usb-gen2-${suffix}` as Exclude<CtlePresetId, 'none'>,
    label: `USB 3.2 Gen 2, A_dc ${signLabel}`,
    source: USB_GEN2_CTLE_SOURCE,
    spec: { dcGainDb: dcDb, fzHz, fp1Hz, fp2Hz },
    adcLinear,
    aacDb,
  };
}

export const CTLE_PRESETS: readonly CtlePreset[] = [
  {
    id: 'usb-gen1-long',
    label: 'USB 3.2 Gen 1, long channel',
    source: USB_GEN1_CTLE_SOURCE,
    spec: {
      dcGainDb: 20 * Math.log10(0.667),
      fzHz: 650e6,
      fp1Hz: 1.95e9,
      fp2Hz: 5e9,
    },
    adcLinear: 0.667,
  },
  {
    id: 'usb-gen1-short',
    label: 'USB 3.2 Gen 1, short channel',
    source: USB_GEN1_CTLE_SOURCE,
    spec: {
      dcGainDb: 0,
      fzHz: 650e6,
      fp1Hz: 650e6,
      fp2Hz: 10e9,
    },
    adcLinear: 1.0,
  },
  makeGen2Preset(0),
  makeGen2Preset(-1),
  makeGen2Preset(-2),
  makeGen2Preset(-3),
  makeGen2Preset(-4),
  makeGen2Preset(-5),
  makeGen2Preset(-6),
];

export function getCtlePreset(id: string): CtlePreset | undefined {
  return CTLE_PRESETS.find(preset => preset.id === id);
}
