import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { build } from 'vite';

// Reuse Vite's HTML parser for source locations. The input HTML is never executed.
const requireFromVite = createRequire(import.meta.resolve('vite'));
const { parse } = await import(pathToFileURL(requireFromVite.resolve('parse5')).href);
const BUNDLE_ID = 'mergen-bundled-plugins';
const PAGES_LIMIT = 25 * 1024 * 1024;
const mib = (bytes) => `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;

function* elements(node) {
  if (node.tagName) yield node;
  for (const child of node.childNodes ?? []) yield* elements(child);
}

function bodyEnd(html) {
  const tags = [...elements(parse(html, { sourceCodeLocationInfo: true, scriptingEnabled: true }))];
  const attribute = (node, name) => node.attrs.find((attr) => attr.name === name)?.value;
  if (tags.some((node) => attribute(node, 'id') === BUNDLE_ID)) {
    throw new Error('The input already contains bundled plugins.');
  }
  const canonical = tags.some((node) => node.tagName === 'link' && attribute(node, 'rel') === 'canonical'
    && attribute(node, 'href') === 'https://mergenscope.com/app.html');
  const root = tags.some((node) => attribute(node, 'id') === 'root');
  const inlineApp = tags.some((node) => node.tagName === 'script' && attribute(node, 'type') === 'module'
    && attribute(node, 'src') === undefined
    && node.childNodes.some((child) => child.value?.includes('mergen-plugins')));
  const offset = tags.find((node) => node.tagName === 'body')?.sourceCodeLocation?.endTag?.startOffset;
  if (!canonical || !root || !inlineApp || offset === undefined) {
    throw new Error('The input must be a built Mergen Scope app.html. Run npm run build first.');
  }
  return offset;
}

async function validationScript() {
  const built = await build({
    configFile: false,
    publicDir: false,
    build: {
      write: false,
      target: 'esnext',
      minify: false,
      lib: {
        entry: fileURLToPath(new URL('./bundle-plugins-browser.ts', import.meta.url)),
        name: 'MergenPluginBundler',
        formats: ['iife'],
      },
    },
  });
  const chunk = built[0]?.output.find((item) => item.type === 'chunk');
  if (!chunk) throw new Error('Could not build the plugin validator.');
  return chunk.code;
}

async function readPlugins(filenames, modeId, fullWorkspace) {
  const script = await validationScript();
  let browser;
  try {
    browser = await chromium.launch({ chromiumSandbox: true });
  } catch (error) {
    if (error instanceof Error && error.message.includes('Executable doesn\'t exist')) {
      throw new Error('Playwright Chromium is missing. Run npx playwright install chromium.');
    }
    throw error;
  }
  try {
    const page = await browser.newPage({ offline: true });
    await page.addScriptTag({ content: script });
    const { limit, builtins } = await page.evaluate(() => ({
      limit: window.MergenPluginBundler.MAX_BUNDLED_SOURCE_BYTES,
      builtins: window.MergenPluginBundler.BUILTIN_PLUGIN_IDS,
    }));
    const ids = new Set(builtins);
    const accepted = [];
    let total = 0;
    for (const filename of filenames) {
      try {
        const remaining = limit - total;
        const sizeError = 'Bundled plugin sources may total at most 20 MiB.';
        if ((await stat(filename)).size > remaining) throw new Error(sizeError);
        const bytes = await readFile(filename);
        if (bytes.length > remaining) throw new Error(sizeError);
        const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
        const checked = await page.evaluate(({ source, limit }) =>
          window.MergenPluginBundler.readPluginManifest(source, limit), { source, limit });
        if (!checked.ok) throw new Error(checked.reason);
        const { manifest } = checked;
        if (ids.has(manifest.id)) throw new Error(`Duplicate or built-in plugin ID "${manifest.id}".`);
        ids.add(manifest.id);
        total += bytes.length;
        accepted.push({ source, manifest, size: bytes.length });
      } catch (error) {
        throw new Error(`${filename}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const { block, error } = await page.evaluate(({ plugins, modeId, fullWorkspace }) => {
      try {
        const { bundledPluginBlock, selectBundledMode } = window.MergenPluginBundler;
        const mode = modeId === undefined ? undefined : selectBundledMode(plugins, modeId, fullWorkspace);
        return { block: bundledPluginBlock(plugins, mode) };
      } catch (error) {
        return { error: error.message };
      }
    }, { plugins: accepted.map(({ source, manifest }) => ({ source, manifest })), modeId, fullWorkspace });
    if (error) throw new Error(error);
    return { block, accepted };
  } finally {
    await browser.close();
  }
}

async function main([input, output, ...args]) {
  const plugins = [];
  let modeId;
  let fullWorkspace = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--mode') {
      if (modeId !== undefined) throw new Error('Specify --mode only once.');
      const id = args[++index];
      if (!id || id.startsWith('--')) throw new Error('--mode requires a mode ID.');
      modeId = id;
    } else if (arg === '--full-workspace') {
      if (fullWorkspace) throw new Error('Specify --full-workspace only once.');
      fullWorkspace = true;
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option "${arg}".`);
    } else {
      plugins.push(arg);
    }
  }
  if (fullWorkspace && !modeId) throw new Error('--full-workspace requires --mode.');
  if (!input || !output || plugins.length === 0) {
    throw new Error('Usage: npm run bundle:plugins -- <input.html> <output.html> <plugin.js> [...] [--mode <modeId> [--full-workspace]]');
  }
  const inputStat = await stat(input, { bigint: true });
  const outputStat = await stat(output, { bigint: true }).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (resolve(input) === resolve(output) || (outputStat
    && inputStat.dev === outputStat.dev && inputStat.ino === outputStat.ino)) {
    throw new Error('The output path must differ from the input file.');
  }
  const html = await readFile(input, 'utf8');
  const offset = bodyEnd(html);
  if (modeId && !html.includes('mergen-bundled-mode')) throw new Error('This app build does not support bundled modes. Run npm run build first.');
  const { block, accepted } = await readPlugins(plugins, modeId, fullWorkspace);
  const result = `${html.slice(0, offset)}${block}\n${html.slice(offset)}`;
  const temporary = join(dirname(output), `.mergen-bundle-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, result, { encoding: 'utf8', flag: 'wx' });
    await rename(temporary, output);
  } finally {
    await rm(temporary, { force: true });
  }
  for (const { manifest, size } of accepted) {
    console.log(`${manifest.name} v${manifest.version} (${size.toLocaleString('en-US')} bytes)`);
  }
  const size = Buffer.byteLength(result);
  console.log(`${output} (${mib(size)})`);
  if (size > PAGES_LIMIT) console.warn('Cloudflare Pages refuses files larger than 25 MiB.');
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
