/// <reference path="../../../plugin-sdk/mergen-plugin.d.ts" />
// @ts-check
/*
 * Simulated two-channel oscilloscope plugin example.
 * Produces time-domain waveforms (`kind: 'traces'`, `domain: 'time'`) and shows
 * `section` headings, a conditional `shownWhen` field (`dutyCycle` for Square waves),
 * typed-array outputs, progress reporting, and cancellation checks.
 */
(() => {
  'use strict';

  const CHANNELS = 2;
  const MAX_RECORD = 500_000; // Two channels stay within the 1,000,000-point reading budget.
  const SIGNAL_HZ = 1000;

  /** @param {FormValues} settings */
  function checkSettings(settings) {
    const sampleRate = Number(settings.sampleRate);
    const recordLength = Number(settings.recordLength);
    if (!Number.isFinite(sampleRate) || sampleRate < 10e3 || sampleRate > 1e9) {
      return 'Sample rate must be between 10 kHz and 1 GHz.';
    }
    if (!Number.isInteger(recordLength) || recordLength < 2 || recordLength > MAX_RECORD) {
      return 'Choose between 2 and 500,000 points per channel.';
    }
    return null;
  }

  definePlugin({
    id: 'example-simulated-scope',
    name: 'Simulated Oscilloscope',
    version: '1.0.0',
    apiVersion: 1,
    author: 'Mergen Scope',
    description: 'Synthetic two-channel time waveforms with conditional square-wave duty cycle.',
    contributes: {
      devices: [{
        id: 'oscilloscope',
        name: 'Simulated Oscilloscope',
        note: 'Synthetic waveform, no hardware',
        transport: { kind: 'none' },
        panel: {
          acquisition: { kind: 'section', title: 'Acquisition' },
          sampleRate: { kind: 'frequency', title: 'Sample rate', help: 'Samples per second.', defaultValue: 1e6, min: 10e3, max: 1e9 },
          recordLength: { kind: 'number', title: 'Record length', help: 'Samples per channel in one reading.', defaultValue: 2048, min: 2, max: MAX_RECORD, integer: true, step: 256 },
          signalSection: { kind: 'section', title: 'Signal' },
          waveform: { kind: 'choice', title: 'Waveform', help: 'Shape of the simulated signal.', defaultValue: 'Sine', options: ['Sine', 'Square'] },
          dutyCycle: {
            kind: 'number',
            title: 'Duty cycle', help: 'Share of each period the square wave is high.',
            unit: '%',
            defaultValue: 50,
            min: 5,
            max: 95,
            step: 5,
            shownWhen: { field: 'waveform', values: ['Square'] },
          },
          amplitude: { kind: 'number', title: 'Amplitude', help: 'Peak level of the signal.', unit: 'V', defaultValue: 1, min: 0, max: 10, step: 0.1 },
          noise: { kind: 'number', title: 'Noise', help: 'Level of the random noise added to the signal.', unit: 'V', defaultValue: 0.01, min: 0, max: 1, step: 0.01 },
          channels: { kind: 'readout', title: 'Channels', help: 'Channels in each reading.' },
        },
        /** @param {DeviceContext<null>} ctx @returns {Promise<DeviceSession>} */
        async connect(ctx) {
          let noiseState = 1;
          return {
            async identify() {
              ctx.signal.throwIfAborted();
              ctx.setReadouts({ channels: CHANNELS });
              return { model: 'Simulated Oscilloscope', firmware: '1.0' };
            },
            check: checkSettings,
            async read(settings) {
              ctx.signal.throwIfAborted();
              const invalid = checkSettings(settings);
              if (invalid) throw new Error(invalid);

              const sampleRate = Number(settings.sampleRate);
              const recordLength = Number(settings.recordLength);
              const waveform = String(settings.waveform);
              const duty = Number(settings.dutyCycle) / 100;
              const amplitude = Number(settings.amplitude);
              const noise = Number(settings.noise);
              const x = { start: 0, step: 1 / sampleRate };
              /** @type {PluginTrace[]} */
              const traces = [];

              for (let ch = 1; ch <= CHANNELS; ch += 1) {
                ctx.signal.throwIfAborted();
                if (recordLength >= 65_536) {
                  ctx.setProgress?.((ch - 1) / CHANNELS, `Acquiring channel ${ch}`);
                }
                const y = new Float32Array(recordLength);
                const phaseOffset = (ch - 1) * 0.25; // Quarter-cycle quadrature offset between CH1 and CH2.
                for (let i = 0; i < recordLength; i += 1) {
                  if (i > 0 && i % 100_000 === 0) ctx.signal.throwIfAborted();
                  const cycle = ((i * SIGNAL_HZ) / sampleRate + phaseOffset) % 1;
                  const clean = waveform === 'Square'
                    ? (cycle < duty ? 1 : -1)
                    : Math.sin(2 * Math.PI * cycle);
                  noiseState = (Math.imul(noiseState, 1664525) + 1013904223) >>> 0;
                  y[i] = amplitude * clean + noise * (2 * (noiseState / 2 ** 32) - 1);
                }
                traces.push({ id: `ch${ch}`, name: `Channel ${ch}`, domain: 'time', x, y, yUnit: 'V' });
              }

              return {
                kind: 'traces',
                name: 'Simulated Oscilloscope',
                traces,
                meta: {
                  'Sample rate': `${sampleRate} Hz`,
                  Waveform: waveform,
                  ...(waveform === 'Square' ? { 'Duty cycle': `${settings.dutyCycle}%` } : {}),
                },
              };
            },
            async close() {
              ctx.log('Disconnected Simulated Oscilloscope.');
            },
          };
        },
      }],
    },
  });
})();
