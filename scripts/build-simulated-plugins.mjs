// Compiles the simulated devices of the development version into plugin files anyone can install.
//   npm run build:simulated-plugins    writes dist-plugins/*.plugin.js, for a release's downloads
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));

/** The built-in IDs are reserved, so the files get their own. */
const PLUGINS = [
  { id: 'simulated-vna', source: 'simulated-vna.ts', name: 'simulatedVnaPlugin' },
  { id: 'simulated-oscilloscope', source: 'simulated-oscilloscope.ts', name: 'simulatedOscilloscopePlugin' },
  { id: 'simulated-spectrum-analyzer', source: 'simulated-spectrum-analyzer.ts', name: 'simulatedSpectrumAnalyzerPlugin' },
];

const header = (source) => `/*
 * Mergen Scope plugin: synthetic data, not real measurements. Install it in App settings > Plugins.
 * Compiled from src/plugins/builtin/${source}. For code to learn from, see examples/plugins/.
 */
`;

/** Returns one { fileName, code } per simulated device. */
export async function buildSimulatedPlugins() {
  const files = [];
  for (const { id, source, name } of PLUGINS) {
    const entry = '\0simulated-plugin';
    const built = await build({
      configFile: false,
      root,
      publicDir: false,
      logLevel: 'warn',
      plugins: [{
        name: 'simulated-plugin-entry',
        resolveId: (request) => (request === 'simulated-plugin' ? entry : undefined),
        load: (request) => (request === entry ? [
          `import { ${name} as plugin } from ${JSON.stringify(resolve(root, 'src/plugins/builtin', source))};`,
          `definePlugin({ ...plugin, id: ${JSON.stringify(id)}, minAppVersion: '0.7.0' });`,
        ].join('\n') : undefined),
      }],
      build: {
        write: false,
        target: 'es2022',
        minify: false,
        rollupOptions: { input: 'simulated-plugin', output: { format: 'iife' }, treeshake: { moduleSideEffects: (file) => file === entry } },
      },
    });
    const chunk = (Array.isArray(built) ? built[0] : built).output.find((item) => item.type === 'chunk');
    if (!chunk) throw new Error(`Could not build ${id}.`);
    files.push({ fileName: `${id}.plugin.js`, code: header(source) + chunk.code.replace(/\r\n/g, '\n') });
  }
  return files;
}

if (process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const folder = resolve(root, 'dist-plugins');
  mkdirSync(folder, { recursive: true });
  for (const { fileName, code } of await buildSimulatedPlugins()) {
    writeFileSync(resolve(folder, fileName), code, 'utf8');
    console.log(`wrote dist-plugins/${fileName}`);
  }
}
