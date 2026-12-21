// Builds plugin-sdk/mergen-plugin.d.ts and plugin-sdk/test-kit.mjs from the app's source.
//   node scripts/build-plugin-sdk.mjs          write both files
//   node scripts/build-plugin-sdk.mjs --check  fail if either file is out of date
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const typesSourcePath = fileURLToPath(new URL('../src/types/plugin.ts', import.meta.url));
const entryPath = fileURLToPath(new URL('./plugin-sdk-entry.ts', import.meta.url));
const dtsOutputPath = fileURLToPath(new URL('../plugin-sdk/mergen-plugin.d.ts', import.meta.url));
const testKitOutputPath = fileURLToPath(new URL('../plugin-sdk/test-kit.mjs', import.meta.url));

const normalize = (text) => text.replace(/\r\n/g, '\n');

const DTS_HEADER = [
  '// ============================================================================',
  '// Mergen Scope — Plugin Author Type Definitions',
  '// ============================================================================',
  '// Generated from src/types/plugin.ts by scripts/build-plugin-sdk.mjs.',
  '// Do not edit by hand.',
  '//',
  '// Use in a classic `.js` plugin file without imports:',
  '//   /// <reference path="./mergen-plugin.d.ts" />',
  '//   // @ts-check',
  '// ============================================================================',
  '',
].join('\n');

const TEST_KIT_HEADER = [
  '// ============================================================================',
  '// Mergen Scope — Plugin Author Test Kit (Node 20+)',
  '// ============================================================================',
  '// Generated from scripts/plugin-sdk-entry.ts and src/domain/plugin-*.ts by',
  '// scripts/build-plugin-sdk.mjs. Do not edit by hand.',
  '//',
  '// WARNING: This tool executes plugin code in Node using node:vm.',
  '// node:vm is NOT a security boundary. Never run plugins you do not trust',
  '// with this test kit.',
  '// ============================================================================',
  '',
].join('\n');

/** Extract the author-facing declarations from src/types/plugin.ts, up to PluginManifest. */
export function buildPluginDts(source = readFileSync(typesSourcePath, 'utf8')) {
  const clean = normalize(source);
  const startMarker = '/** Real and imaginary component arrays';
  const endMarker = '/** External source and its validated declarations. */';
  const start = clean.indexOf(startMarker);
  const end = clean.indexOf(endMarker);
  if (start < 0 || end < 0 || end <= start) {
    throw new Error('Could not locate plugin contract markers in src/types/plugin.ts.');
  }
  const body = clean
    .slice(start, end)
    .trimEnd()
    .replace(/^export (?=(?:interface|type) )/gm, '');

  const globalDecl = [
    '',
    '/**',
    ' * Register a Mergen Scope plugin. Call once, synchronously, at the top level of',
    ' * a classic `.js` file (no `import` or `export`).',
    ' */',
    'declare function definePlugin(definition: PluginDefinition): void;',
    '',
  ].join('\n');

  return `${DTS_HEADER}${body}\n${globalDecl}`;
}

/** Extract the exact contract types block shown in docs/guide/plugin-reference-for-ai.md. */
export function buildReferenceTypes(source = readFileSync(typesSourcePath, 'utf8')) {
  const clean = normalize(source);
  const startMarker = '/** Real and imaginary component arrays';
  const endMarker = '/** Declarative subset of an external device, validated before installation. */';
  const start = clean.indexOf(startMarker);
  const end = clean.indexOf(endMarker);
  if (start < 0 || end < 0 || end <= start) {
    throw new Error('Could not locate public contract markers in src/types/plugin.ts.');
  }
  const body = clean.slice(start, end).trimEnd();
  return `${body}\n\n/** Register a plugin once, synchronously, at top level of a classic .js file. */\ndeclare function definePlugin(definition: PluginDefinition): void;`;
}

async function buildTestKit() {
  const built = await build({
    configFile: false,
    publicDir: false,
    logLevel: 'silent',
    build: {
      write: false,
      target: 'node20',
      minify: false,
      sourcemap: false,
      lib: {
        entry: entryPath,
        formats: ['es'],
        fileName: () => 'test-kit.mjs',
      },
      rollupOptions: {
        external: [/^node:/],
      },
    },
  });
  const outputs = Array.isArray(built) ? built : [built];
  const chunk = outputs[0]?.output.find((item) => item.type === 'chunk');
  if (!chunk) throw new Error('Could not build plugin-sdk/test-kit.mjs.');
  const code = normalize(chunk.code).trimEnd();
  return `${TEST_KIT_HEADER}${code}\n`;
}

async function main() {
  const checkOnly = process.argv.includes('--check');
  const dts = buildPluginDts();
  const kit = await buildTestKit();

  // Guard against accidental machine-specific paths in the checked-in bundle.
  const normalizedRoot = root.replace(/\\/g, '/').replace(/\/$/, '');
  if (kit.includes(normalizedRoot) || kit.includes(root)) {
    throw new Error('Generated test-kit.mjs contains a machine-specific workspace path.');
  }

  if (checkOnly) {
    const stale = [];
    if (!existsSync(dtsOutputPath) || normalize(readFileSync(dtsOutputPath, 'utf8')) !== dts) {
      stale.push('plugin-sdk/mergen-plugin.d.ts');
    }
    if (!existsSync(testKitOutputPath) || normalize(readFileSync(testKitOutputPath, 'utf8')) !== kit) {
      stale.push('plugin-sdk/test-kit.mjs');
    }
    if (stale.length > 0) {
      console.error(`${stale.join(', ')} out of date: run node scripts/build-plugin-sdk.mjs`);
      process.exit(1);
    }
    return;
  }

  mkdirSync(dirname(dtsOutputPath), { recursive: true });
  writeFileSync(dtsOutputPath, dts, 'utf8');
  writeFileSync(testKitOutputPath, kit, 'utf8');
  console.log(`wrote ${dtsOutputPath}`);
  console.log(`wrote ${testKitOutputPath}`);
}

const isMain = process.argv[1] !== undefined
  && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  await main();
}
