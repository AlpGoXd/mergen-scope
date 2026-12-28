/// <reference path="../../../plugin-sdk/mergen-plugin.d.ts" />
// @ts-check
/*
 * Bench VNA bridge protocol (specific to this example).
 * One JSON object per WebSocket text message, at ws://127.0.0.1:8765/.
 * Requests carry an integer id starting at 1 per connection and an op:
 *   { id, op: "identify" }
 *   { id, op: "read", startHz, stopHz, points, measure: "S11" | "S11 + S21" }
 *   { id, op: "close" }
 * Reply once per request, in request order, with { id, result } or
 * { id, error: "short reason" }. Echo the request id. Don't send unsolicited messages.
 * Results:
 *   identify: { model, firmware?, serialNumber? }
 *   read: { z0, freqHz, s: { S11: { re, im }, S21?: { re, im } } }
 *   close: null (acknowledges release of the instrument)
 * Frequencies are in Hz and z0 is in ohms. Return the actual measured frequencies,
 * strictly increasing, with exactly the requested number of points in each array.
 * Include S21 only for "S11 + S21". The host closes the socket after the close call.
 */
(() => {
  'use strict';

  const maxPoints = 20_001;
  const maxFrequency = 6e9;
  const measures = ['S11', 'S11 + S21'];
  /** @param {unknown} value @returns {value is Record<string, unknown>} */
  const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  /** @param {unknown} value @param {number} max @returns {value is string} */
  const isText = (value, max) => typeof value === 'string' && value.length <= max && value.trim().length > 0;

  /** @param {FormValues} settings */
  function checkSweep(settings) {
    const startHz = Number(settings.startHz);
    const stopHz = Number(settings.stopHz);
    const points = Number(settings.points);
    const measure = String(settings.measure);
    if (!Number.isFinite(startHz) || !Number.isFinite(stopHz) || startHz < 0 || stopHz > maxFrequency) {
      return 'Frequencies must be between 0 Hz and 6 GHz.';
    }
    if (stopHz <= startHz) return 'Stop must be above Start.';
    if (!Number.isInteger(points) || points < 2 || points > maxPoints) {
      return 'Choose between 2 and 20,001 points.';
    }
    if (!measures.includes(measure)) return 'Choose which S-parameters to measure.';
    return null;
  }

  /** @param {unknown} result @returns {DeviceIdentity} */
  function readIdentity(result) {
    if (!isObject(result) || !isText(result.model, 120)) throw new Error('The bridge returned an invalid model.');
    const { model, firmware, serialNumber } = result;
    if ((firmware !== undefined && !isText(firmware, 120))
      || (serialNumber !== undefined && !isText(serialNumber, 120))) {
      throw new Error('The bridge returned invalid instrument details.');
    }
    return {
      model,
      ...(firmware !== undefined ? { firmware } : {}),
      ...(serialNumber !== undefined ? { serialNumber } : {}),
    };
  }

  /** @param {unknown} result @param {number} points @param {string} measure @returns {DeviceReading} */
  function readSweep(result, points, measure) {
    if (!isObject(result) || typeof result.z0 !== 'number' || !Number.isFinite(result.z0) || result.z0 <= 0) {
      throw new Error('The bridge returned an invalid reference impedance.');
    }
    const { z0, freqHz, s } = result;
    if (!Array.isArray(freqHz) || freqHz.length !== points || freqHz.some((frequency, index) =>
      typeof frequency !== 'number' || !Number.isFinite(frequency) || frequency < 0 || (index > 0 && frequency <= freqHz[index - 1]))) {
      throw new Error('The bridge returned invalid sweep frequencies.');
    }
    const parameters = measure === 'S11' ? ['S11'] : ['S11', 'S21'];
    if (!isObject(s) || Object.keys(s).length !== parameters.length) {
      throw new Error('The bridge returned the wrong S-parameters.');
    }
    /** @type {Record<string, PluginComplexArray>} */
    const components = {};
    /** @param {unknown} values @returns {values is number[]} */
    const isSeries = values => Array.isArray(values) && values.length === points
      && values.every(v => typeof v === 'number' && Number.isFinite(v));
    for (const key of parameters) {
      const entry = s[key];
      if (!isObject(entry) || !isSeries(entry.re) || !isSeries(entry.im)) {
        throw new Error(`The bridge returned invalid ${key} samples.`);
      }
      components[key] = { re: entry.re, im: entry.im };
    }
    return { kind: 'network', network: { name: 'Bench VNA', ports: 2, z0, freqHz, s: components } };
  }

  definePlugin({
    id: 'bridge-vna',
    name: 'Bench VNA Bridge',
    version: '1.0.0',
    apiVersion: 1,
    author: 'Mergen Scope',
    description: 'Measure S-parameters with a VNA through a local WebSocket bridge.',
    contributes: {
      devices: [{
        id: 'bench-vna',
        name: 'Bench VNA',
        note: 'Requires the local bridge program',
        transport: { kind: 'websocket', defaultPort: 8765 },
        panel: {
          startHz: { kind: 'frequency', title: 'Start', help: 'First frequency of the sweep.', min: 0, max: maxFrequency, defaultValue: 800e6 },
          stopHz: { kind: 'frequency', title: 'Stop', help: 'Last frequency of the sweep.', min: 0, max: maxFrequency, defaultValue: 1200e6 },
          points: { kind: 'number', title: 'Points', help: 'Measured frequencies per sweep.', min: 2, max: maxPoints, integer: true, defaultValue: 101 },
          measure: { kind: 'choice', title: 'Measure', help: 'S11 alone, or S11 and S21 together.', options: measures, defaultValue: 'S11 + S21' },
        },
        /** @param {DeviceContext<MessageLink>} ctx @returns {Promise<DeviceSession>} */
        async connect({ link, signal }) {
          let nextId = 1;
          /** @param {string} op @param {Record<string, unknown>} fields @param {number} timeoutMs */
          async function request(op, fields, timeoutMs) {
            const id = nextId++;
            await link.send({ id, op, ...fields });
            const reply = await link.receive({ timeoutMs });
            if (!isObject(reply) || reply.id !== id || Object.keys(reply).length !== 2) {
              throw new Error(`The bridge returned an invalid ${op} reply.`);
            }
            if (Object.hasOwn(reply, 'error') && isText(reply.error, 300)) throw new Error(reply.error);
            if (!Object.hasOwn(reply, 'result')) throw new Error(`The bridge returned an invalid ${op} reply.`);
            return reply.result;
          }

          return {
            async identify() {
              signal.throwIfAborted();
              return readIdentity(await request('identify', {}, 25_000));
            },
            check: checkSweep,
            async read(settings) {
              signal.throwIfAborted();
              const invalid = checkSweep(settings);
              if (invalid) throw new Error(invalid);
              const startHz = Number(settings.startHz);
              const stopHz = Number(settings.stopHz);
              const points = Number(settings.points);
              const measure = String(settings.measure);
              const result = await request('read', { startHz, stopHz, points, measure }, 25_000);
              return readSweep(result, points, measure);
            },
            async close() {
              // The host also closes the link if the instrument cannot acknowledge.
              if (await request('close', {}, 500) !== null) throw new Error('The bridge returned an invalid close reply.');
            },
          };
        },
      }],
    },
  });
})();
