/// <reference path="../../plugin-sdk/mergen-plugin.d.ts" />
// @ts-check
/*
 * Simulated spectrum analyzer plugin example.
 * Produces a frequency-domain trace (`kind: 'traces'`, `domain: 'frequency'`)
 * with a 75 MHz carrier, optional 2nd/3rd harmonics, RBW-scaled noise floor,
 * live readouts, an action button, and automatic RBW clamping via `ctx.setSettings`.
 */
(() => {
  'use strict';

  const MAX_POINTS = 1_000_000;
  const MAX_FREQ_HZ = 6e9;
  const CARRIER_HZ = 75e6;
  const RBW_OPTIONS = ['1 kHz', '10 kHz', '100 kHz', '1 MHz'];

  /** @param {string} choice */
  function rbwHz(choice) {
    return Number.parseInt(choice, 10) * (choice.endsWith('MHz') ? 1e6 : 1e3);
  }

  /** @param {FormValues} settings */
  function checkSettings(settings) {
    const start = Number(settings.start);
    const stop = Number(settings.stop);
    const points = Number(settings.points);
    if (!Number.isFinite(start) || !Number.isFinite(stop) || start < 0 || stop > MAX_FREQ_HZ || stop <= start) {
      return 'Stop frequency must be above Start and within 0 Hz to 6 GHz.';
    }
    if (!Number.isInteger(points) || points < 2 || points > MAX_POINTS) {
      return 'Choose between 2 and 1,000,000 points.';
    }
    // Uniform x = start + i * step must stay strictly increasing in float64.
    if ((stop - start) / (points - 1) <= stop * Number.EPSILON) {
      return 'Widen the frequency span or reduce the point count.';
    }
    return null;
  }

  definePlugin({
    id: 'example-simulated-spectrum',
    name: 'Example Spectrum Analyzer',
    version: '1.0.0',
    apiVersion: 1,
    author: 'Mergen Scope',
    description: 'Synthetic spectrum sweep with carrier, harmonics, readouts and RBW clamping.',
    contributes: {
      devices: [{
        id: 'spectrum-analyzer',
        name: 'Simulated Spectrum Analyzer',
        note: 'Synthetic sweep, no hardware',
        transport: { kind: 'none' },
        panel: {
          start: { kind: 'frequency', title: 'Start', help: 'First frequency of the sweep.', defaultValue: 50e6, min: 0, max: MAX_FREQ_HZ },
          stop: { kind: 'frequency', title: 'Stop', help: 'Last frequency of the sweep.', defaultValue: 250e6, min: 0, max: MAX_FREQ_HZ },
          points: { kind: 'number', title: 'Points', help: 'Measured frequencies per sweep.', defaultValue: 1001, min: 2, max: MAX_POINTS, integer: true, step: 100 },
          referenceLevel: { kind: 'number', title: 'Reference level', help: 'Highest level the analyzer shows. Stronger signals are cut off here.', unit: 'dBm', defaultValue: 0, min: -130, max: 30, step: 5 },
          rbw: { kind: 'choice', title: 'RBW', help: 'Resolution bandwidth. Narrower separates close signals and lowers the noise.', defaultValue: '100 kHz', options: RBW_OPTIONS },
          showHarmonics: { kind: 'boolean', title: 'Include harmonics', help: 'Add harmonics to the simulated signal.', defaultValue: true },
          peakPower: { kind: 'readout', title: 'Peak power', help: 'Strongest level in the last sweep.', unit: 'dBm' },
          sweeps: { kind: 'readout', title: 'Sweeps', help: 'Sweeps since the last reset.' },
          resetCounter: { kind: 'action', title: 'Reset counter', help: 'Set the sweep count to zero.' },
        },
        /** @param {DeviceContext<null>} ctx @returns {Promise<DeviceSession>} */
        async connect(ctx) {
          let sweeps = 0;
          let noiseState = 1;
          const publish = (/** @type {number | null} */ peak) => {
            // Optional chaining keeps compatibility with Mergen Scope 0.7.0.
            ctx.setReadouts?.({ sweeps, peakPower: peak });
          };

          return {
            async identify() {
              ctx.signal.throwIfAborted();
              publish(null);
              return { model: 'Example Spectrum Analyzer', firmware: '1.0' };
            },
            check: checkSettings,
            async action(id) {
              ctx.signal.throwIfAborted();
              if (id === 'resetCounter') {
                sweeps = 0;
                publish(null);
              }
            },
            async read(settings) {
              ctx.signal.throwIfAborted();
              const invalid = checkSettings(settings);
              if (invalid) throw new Error(invalid);

              const start = Number(settings.start);
              const stop = Number(settings.stop);
              const points = Number(settings.points);
              const referenceLevel = Number(settings.referenceLevel);
              const showHarmonics = settings.showHarmonics === true;
              let rbwChoice = String(settings.rbw);
              if (!RBW_OPTIONS.includes(rbwChoice)) throw new Error('Invalid RBW choice.');

              const span = stop - start;
              if (rbwHz(rbwChoice) > span) {
                rbwChoice = [...RBW_OPTIONS].reverse().find(option => rbwHz(option) <= span) ?? '1 kHz';
                if (rbwChoice !== settings.rbw) ctx.setSettings?.({ rbw: rbwChoice });
              }

              const rbw = rbwHz(rbwChoice);
              const step = span / (points - 1);
              const noiseFloor = -165 + 10 * Math.log10(rbw);
              const width = Math.max(rbw, step);
              const y = new Float32Array(points);
              let peak = -Infinity;

              for (let i = 0; i < points; i += 1) {
                if (i > 0 && i % 50_000 === 0) {
                  ctx.signal.throwIfAborted();
                  ctx.setProgress?.(i / points, 'Sweeping spectrum');
                }
                const frequency = start + i * step;
                noiseState = (Math.imul(noiseState, 1664525) + 1013904223) >>> 0;
                const noise = noiseFloor + 6 * (noiseState / 2 ** 32 - 0.5);
                const carrier = -22 - 12 * ((frequency - CARRIER_HZ) / width) ** 2;
                let value = Math.max(noise, carrier);
                if (showHarmonics) {
                  const second = -49 - 12 * ((frequency - 2 * CARRIER_HZ) / width) ** 2;
                  const third = -62 - 12 * ((frequency - 3 * CARRIER_HZ) / width) ** 2;
                  value = Math.max(value, second, third);
                }
                const sample = Math.min(referenceLevel, value);
                y[i] = sample;
                if (sample > peak) peak = sample;
              }

              sweeps += 1;
              publish(Number(peak.toFixed(2)));
              return {
                kind: 'traces',
                name: 'Example Spectrum',
                traces: [{
                  id: 'spectrum',
                  name: 'Spectrum',
                  domain: 'frequency',
                  // Uniform axis avoids sending a second large array across the worker boundary.
                  x: { start, step },
                  y,
                  yUnit: 'dBm',
                }],
                meta: {
                  'Resolution bandwidth': rbwChoice,
                  'Reference level': `${referenceLevel} dBm`,
                },
              };
            },
            async close() {
              ctx.log('Disconnected Example Spectrum Analyzer.');
            },
          };
        },
      }],
    },
  });
})();
