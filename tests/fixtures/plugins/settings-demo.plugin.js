/// <reference path="../../../plugin-sdk/mergen-plugin.d.ts" />
// @ts-check
definePlugin({
  id: 'settings-demo',
  name: 'Settings Demo',
  version: '1.0.0',
  apiVersion: 1,
  author: 'Browser tests',
  description: 'Exercises plugin settings, linked fields, and remembered exporter options.',
  settings: {
    operator: {
      kind: 'text',
      title: 'Operator',
      help: 'Name included in exports and device identification.',
      defaultValue: 'Default lab',
      maxLength: 60,
    },
    limit: {
      kind: 'number',
      title: 'Limit',
      help: 'Integer threshold from 1 to 100.',
      defaultValue: 10,
      min: 1,
      max: 100,
      integer: true,
    },
    linkedNote: {
      kind: 'text',
      title: 'Linked note',
      help: 'Shared starting value for fields with the same key and kind.',
      defaultValue: 'initial-note',
      maxLength: 60,
    },
  },
  contributes: {
    devices: [{
      id: 'probe',
      name: 'Settings probe',
      transport: { kind: 'none' },
      panel: {
        linkedNote: {
          kind: 'text',
          title: 'Linked note',
          defaultValue: 'device-default',
          maxLength: 60,
        },
        points: {
          kind: 'number',
          title: 'Points',
          defaultValue: 10,
          min: 2,
          max: 100,
          integer: true,
        },
      },
      /** @param {DeviceContext<null>} ctx @returns {Promise<DeviceSession>} */
      async connect(ctx) {
        const operator = String(ctx.settings.operator ?? '');
        return {
          async identify() {
            return { model: 'Probe ' + operator };
          },
          async read() {
            ctx.signal.throwIfAborted();
            return {
              kind: 'traces',
              name: 'Settings probe',
              traces: [{
                id: 'ch1',
                name: 'Channel 1',
                domain: 'time',
                x: { start: 0, step: 1e-3 },
                y: [0, 1],
                yUnit: 'V',
              }],
            };
          },
          async close() {},
        };
      },
    }],
    exporters: [{
      id: 'summary',
      title: 'Settings summary (.txt)',
      fileExtension: '.txt',
      options: {
        linkedNote: {
          kind: 'text',
          title: 'Linked note',
          defaultValue: 'exporter-default',
          maxLength: 60,
        },
        tag: {
          kind: 'text',
          title: 'Run tag',
          defaultValue: 'run-a',
          maxLength: 60,
        },
        includeHeader: {
          kind: 'boolean',
          title: 'Include header',
          defaultValue: true,
        },
      },
      export(input, options, ctx) {
        const lines = [
          'pane=' + input.name,
          'operator=' + String(ctx.settings.operator ?? ''),
          'limit=' + String(ctx.settings.limit ?? ''),
          'linkedNote=' + String(options.linkedNote ?? ''),
          'tag=' + String(options.tag ?? ''),
          'includeHeader=' + String(options.includeHeader ?? ''),
        ];
        return { data: lines.join('\n'), fileName: 'settings-summary' };
      },
    }],
  },
});
