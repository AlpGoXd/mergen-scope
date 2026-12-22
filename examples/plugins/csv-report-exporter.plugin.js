/// <reference path="../../plugin-sdk/mergen-plugin.d.ts" />
// @ts-check
/*
 * CSV report exporter plugin example.
 * Exports a summary table and optional sample rows for every visible trace in the
 * target pane, with configurable delimiter, precision, header note and `shownWhen` options.
 */
(() => {
  'use strict';

  /** @param {string} choice */
  function separator(choice) {
    if (choice === 'Semicolon') return ';';
    if (choice === 'Tab') return '\t';
    return ',';
  }

  /** @param {string | number} raw @param {string} sep */
  function csvCell(raw, sep) {
    const text = String(raw);
    if (text.includes(sep) || text.includes('"') || text.includes('\n') || text.includes('\r')) {
      return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
  }

  /** @param {readonly (string | number)[]} cells @param {string} sep */
  function csvRow(cells, sep) {
    return cells.map(cell => csvCell(cell, sep)).join(sep);
  }

  /** @param {number} value @param {number} digits */
  function formatNumber(value, digits) {
    return Number(value.toPrecision(digits)).toString();
  }

  definePlugin({
    id: 'example-csv-report-exporter',
    name: 'Example CSV Report Exporter',
    version: '1.0.0',
    apiVersion: 1,
    author: 'Mergen Scope',
    description: 'Exports a trace summary and sample table as a configurable CSV report.',
    contributes: {
      exporters: [{
        id: 'csv-report',
        title: 'Summary CSV report (.csv)',
        fileExtension: '.csv',
        options: {
          delimiter: { kind: 'choice', title: 'Delimiter', help: 'Character between the columns.', defaultValue: 'Comma', options: ['Comma', 'Semicolon', 'Tab'] },
          includeHeader: { kind: 'boolean', title: 'Include summary header', help: 'Start the file with a short summary of the traces.', defaultValue: true },
          comment: {
            kind: 'text',
            title: 'Report note', help: 'Your own text, added to the summary.',
            defaultValue: '',
            maxLength: 120,
            shownWhen: { field: 'includeHeader', values: [true] },
          },
          includeSamples: { kind: 'boolean', title: 'Include sample rows', help: 'Add every sample of the traces.', defaultValue: true },
          precision: {
            kind: 'number',
            title: 'Y significant digits', help: 'Digits kept for each Y value.',
            defaultValue: 6,
            min: 2,
            max: 12,
            integer: true,
            step: 1,
            shownWhen: { field: 'includeSamples', values: [true] },
          },
        },
        export(input, options, ctx) {
          ctx.signal.throwIfAborted();
          if (input.traces.length === 0) {
            throw new Error('No visible traces to export.');
          }

          const sep = separator(String(options.delimiter));
          const includeHeader = options.includeHeader === true;
          const includeSamples = options.includeSamples === true;
          const precision = Number(options.precision);
          const comment = String(options.comment ?? '').trim();
          /** @type {string[]} */
          const lines = [];

          if (includeHeader) {
            lines.push(csvRow(['Pane', input.name], sep));
            if (comment) lines.push(csvRow(['Note', comment], sep));
            if (input.networks.length > 0) {
              lines.push(csvRow(['Networks', input.networks.map(n => `${n.name} (${n.ports}-port)`).join('; ')], sep));
            }
            lines.push('');
            lines.push(csvRow(['Trace', 'Domain', 'Unit', 'Points', 'X min', 'X max', 'Y min', 'Y max', 'Y mean'], sep));
            for (const trace of input.traces) {
              ctx.signal.throwIfAborted();
              let yMin = Infinity;
              let yMax = -Infinity;
              let ySum = 0;
              for (let i = 0; i < trace.y.length; i += 1) {
                const v = trace.y[i] ?? 0;
                if (v < yMin) yMin = v;
                if (v > yMax) yMax = v;
                ySum += v;
              }
              const mean = trace.y.length > 0 ? ySum / trace.y.length : 0;
              const xMin = trace.x[0] ?? 0;
              const xMax = trace.x[trace.x.length - 1] ?? 0;
              lines.push(csvRow([
                trace.name,
                trace.domain,
                trace.yUnit,
                trace.y.length,
                String(xMin),
                String(xMax),
                formatNumber(yMin, precision),
                formatNumber(yMax, precision),
                formatNumber(mean, precision),
              ], sep));
            }
          }

          if (includeSamples) {
            if (lines.length > 0) lines.push('');
            lines.push(csvRow(['Trace', 'X', 'Y', 'Unit'], sep));
            let totalRows = 0;
            for (const trace of input.traces) totalRows += trace.x.length;
            let written = 0;
            for (const trace of input.traces) {
              for (let i = 0; i < trace.x.length; i += 1) {
                if (written > 0 && written % 25_000 === 0) {
                  ctx.signal.throwIfAborted();
                  ctx.setProgress?.(written / totalRows, 'Formatting CSV rows');
                }
                lines.push(csvRow([
                  trace.name,
                  // Full precision: rounding X would merge neighbouring GHz points.
                  String(trace.x[i] ?? ''),
                  formatNumber(trace.y[i] ?? 0, precision),
                  trace.yUnit,
                ], sep));
                written += 1;
              }
            }
          }

          return {
            data: `${lines.join('\n')}\n`,
            fileName: `${input.name}-report`,
          };
        },
      }],
    },
  });
})();
