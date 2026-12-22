/// <reference path="../../plugin-sdk/mergen-plugin.d.ts" />
// @ts-check
/*
 * Text log parser plugin example for the `.mlog` format (see sample-logger.mlog).
 * Header lines start with `#`:
 *   # MERGEN-LOG v1
 *   # title: 1 kHz Quadrature Capture
 *   # domain: time        ("time" or "frequency")
 *   # unit: V
 *   # columns: time_s, ch1, ch2
 * Followed by comma-separated rows where column 0 is strictly increasing X.
 */
(() => {
  'use strict';

  const MAGIC = '# MERGEN-LOG v1';
  const MAX_TRACES = 16;
  const MAX_TOTAL_POINTS = 1_000_000;

  /** Blank cells are missing data, not zero: Number('') would be 0. @param {string | undefined} cell */
  function readNumber(cell) {
    const text = (cell ?? '').trim();
    return text ? Number(text) : NaN;
  }

  /** @param {string} raw @param {number} index */
  function makeTraceId(raw, index) {
    const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40);
    return cleaned || `ch${index + 1}`;
  }

  definePlugin({
    id: 'example-text-log-parser',
    name: 'Example Bench Logger Parser',
    version: '1.0.0',
    apiVersion: 1,
    author: 'Mergen Scope',
    description: 'Reads comma-separated .mlog text captures with header metadata.',
    contributes: {
      parsers: [{
        id: 'mlog',
        name: 'Bench Logger (.mlog)',
        extensions: ['.mlog'],
        detect(input, ctx) {
          ctx.signal.throwIfAborted();
          // `head` may cut a multi-byte UTF-8 character at 64 KiB, so use non-fatal decode for sniffing.
          const preview = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(input.head);
          const firstLine = preview.split(/\r?\n/, 1)[0]?.trim() ?? '';
          return firstLine === MAGIC;
        },
        parse(input, ctx) {
          ctx.signal.throwIfAborted();
          let text;
          try {
            text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(input.bytes);
          } catch {
            throw new Error('File is not valid UTF-8 text.');
          }

          const lines = text.split(/\r?\n/);
          /** @type {Record<string, string>} */
          const headers = {};
          /** @type {string[]} */
          const dataLines = [];
          let sawMagic = false;

          for (let i = 0; i < lines.length; i += 1) {
            const line = (lines[i] ?? '').trim();
            if (!line) continue;
            if (!sawMagic) {
              if (line !== MAGIC) throw new Error(`Expected "${MAGIC}" on the first line.`);
              sawMagic = true;
              continue;
            }
            if (line.startsWith('#')) {
              const sep = line.indexOf(':');
              if (sep > 1) {
                const key = line.slice(1, sep).trim().toLowerCase();
                const value = line.slice(sep + 1).trim();
                if (key && value) headers[key] = value;
              }
            } else {
              dataLines.push(line);
            }
          }

          if (!sawMagic) throw new Error('File is empty.');
          const domain = headers.domain === 'frequency' ? 'frequency' : headers.domain === 'time' ? 'time' : null;
          if (!domain) throw new Error('Header must set "# domain: time" or "# domain: frequency".');

          const yUnit = (headers.unit ?? '').slice(0, 20);
          const columnNames = (headers.columns ?? '').split(',').map(part => part.trim()).filter(Boolean);
          if (columnNames.length < 2) throw new Error('Header must list X and at least one Y column in "# columns:".');

          const channelNames = columnNames.slice(1);
          if (channelNames.length > MAX_TRACES) {
            throw new Error(`At most ${MAX_TRACES} channels are supported.`);
          }
          const rows = dataLines.length;
          if (rows < 2) throw new Error('File must contain at least two data rows.');
          if (rows * channelNames.length > MAX_TOTAL_POINTS) {
            throw new Error('File exceeds the 1,000,000-point total trace budget.');
          }

          const x = new Float64Array(rows);
          const ys = channelNames.map(() => new Float64Array(rows));

          for (let r = 0; r < rows; r += 1) {
            if (r > 0 && r % 25_000 === 0) {
              ctx.signal.throwIfAborted();
              ctx.setProgress?.(r / rows, 'Parsing log rows');
            }
            const parts = (dataLines[r] ?? '').split(',');
            if (parts.length !== channelNames.length + 1) {
              throw new Error(`Row ${r + 1} has ${parts.length} values; expected ${channelNames.length + 1}.`);
            }
            const xVal = readNumber(parts[0]);
            if (!Number.isFinite(xVal) || (r > 0 && xVal <= (x[r - 1] ?? -Infinity))) {
              throw new Error(`Row ${r + 1} has a missing, non-finite or non-increasing X value.`);
            }
            x[r] = xVal;
            for (let c = 0; c < channelNames.length; c += 1) {
              const yVal = readNumber(parts[c + 1]);
              if (!Number.isFinite(yVal)) {
                throw new Error(`Row ${r + 1}, column ${c + 2} is empty or not a finite number.`);
              }
              const target = ys[c];
              if (target) target[r] = yVal;
            }
          }

          /** @type {Set<string>} */
          const usedIds = new Set();
          /** @type {PluginTrace[]} */
          const traces = channelNames.map((label, index) => {
            let id = makeTraceId(label, index);
            if (usedIds.has(id)) id = `${id.slice(0, 35)}_${index + 1}`;
            usedIds.add(id);
            return {
              id,
              name: label.slice(0, 120),
              domain,
              x,
              y: ys[index] ?? new Float64Array(rows),
              yUnit,
            };
          });

          const name = (headers.title || input.fileName).trim().slice(0, 120) || 'Log';
          return {
            kind: 'traces',
            name,
            traces,
            meta: {
              Format: 'Bench Logger v1',
              'X column': (columnNames[0] ?? 'x').slice(0, 500),
            },
          };
        },
      }],
    },
  });
})();
