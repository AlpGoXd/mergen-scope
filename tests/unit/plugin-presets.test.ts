import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadPluginSource } from '../../plugin-sdk/test-kit.mjs';
import { validatePluginManifest } from '../../src/domain/plugin-manifest';
import { defaultFormValues } from '../../src/domain/plugin-form';
import { applyWorkspacePreset, presetCandidates } from '../../src/domain/workspace/workspace-preset';
import { initialWorkspaceEngine, workspaceEngineReducer } from '../../src/stores/aggregate-workspace-store';
import { parseTouchstoneFile } from '../../src/domain/parsers/touchstone';
import type { PluginManifest, PresetDefinition } from '../../src/types/plugin';

const source = readFileSync(new URL('../../examples/plugins/antenna-check.plugin.js', import.meta.url), 'utf8');
const loadExample = () => loadPluginSource(source) as PluginManifest;
const sweep = '# MHz S RI R 50\n27 0.5 0\n28 0.1 0\n29 0.3 0\n';

function examplePreset() {
  const preset = loadExample().contributes.presets?.[0];
  if (!preset) throw new Error('Expected the example preset.');
  return preset;
}

function addSweep(engine: ReturnType<typeof initialWorkspaceEngine>, id: string) {
  return workspaceEngineReducer(engine, {
    type: 'change',
    command: { slice: 'files', action: {
      type: 'ADD_PARSED_FILE', payload: { id, fileName: `${id}.s1p`, parsed: parseTouchstoneFile(sweep, `${id}.s1p`), text: sweep },
    } },
  });
}

const apply = (preset: PresetDefinition, bindings: Readonly<Record<string, string>> = {}) => ({
  preset, bindings, values: defaultFormValues(preset.inputs ?? {}), key: 'test', maxGrid: 4 as const,
});

describe('preset and mode manifests', () => {
  it('accepts the example through the test kit and validates the stored manifest again', () => {
    const manifest = loadExample();
    expect(manifest.contributes.modes?.[0]?.preset).toBe('antenna-check');
    expect(validatePluginManifest(manifest)).toEqual({ ok: true, manifest });
  });

  it('rejects unsupported fields, conditions, pane cells and ambiguous labels', () => {
    const manifest = loadExample();
    const preset = examplePreset();
    const pane = preset.layout.panes[0];
    const marker = preset.markers?.[0];
    for (const bad of [
      { ...preset, callback: () => 0 },
      { ...preset, inputs: { x: { kind: 'action', title: 'Run' } } },
      { ...preset, layout: { ...preset.layout, panes: [pane, pane] } },
      { ...preset, layout: { ...preset.layout, panes: [{ ...pane, cell: [1, 0] }] } },
      { ...preset, layout: { ...preset.layout, panes: [{ ...pane, view: 'custom' }] } },
      { ...preset, markers: [marker, marker] },
      { ...preset, markers: [{ ...marker, at: { input: 'missing' } }] },
    ]) {
      expect(validatePluginManifest({ ...manifest, contributes: { presets: [bad] } })).toMatchObject({
        ok: false, reason: expect.stringContaining('Preset "antenna-check"'),
      });
    }
  });

  it('rejects unsafe mode toolbar values and unresolved preset and readout references', () => {
    const manifest = loadExample();
    const mode = manifest.contributes.modes?.[0];
    for (const bad of [
      { ...mode, preset: 'another-plugin/antenna-check' },
      { ...mode, show: { ...mode?.show, toolbar: ['script'] } },
      { ...mode, guide: { ...mode?.guide, readouts: ['Unknown'] } },
    ]) {
      expect(validatePluginManifest({ ...manifest, contributes: { ...manifest.contributes, modes: [bad] } })).toMatchObject({
        ok: false, reason: expect.stringContaining('Mode "antenna-simple"'),
      });
    }
  });
});

describe('applying a workspace preset', () => {
  it('warns about unavailable traces and still lays out the panes', () => {
    const engine = initialWorkspaceEngine();
    const result = applyWorkspacePreset(engine.present, apply(examplePreset()));
    expect(result.warnings).toEqual(['Missing trace s11.']);
    expect(result.state.panes.panes.map(pane => pane.renderMode)).toEqual(['cartesian', 'smith']);
    expect(result.state.markers.markers).toEqual([]);
  });

  it('adds panes and measured markers as one undo step while keeping both original files', () => {
    const preset = examplePreset();
    const engine = addSweep(addSweep(initialWorkspaceEngine(), 'sweep-a'), 'sweep-b');
    expect(presetCandidates(engine.present, preset).s11).toHaveLength(2);
    const application = apply(preset, { s11: 'sweep-b' });
    const next = workspaceEngineReducer(engine, { type: 'change', command: { slice: 'plugin-preset', application } });
    expect(next.history.past).toHaveLength(engine.history.past.length + 1);
    expect(next.present.files.files.map(file => file.id)).toEqual(['sweep-a', 'sweep-b']);
    expect(next.present.markers.markers).toMatchObject([
      { label: 'Best match', freq: 28e6, amp: 1.2222222222222223, interpolated: false },
      { label: 'Planned', freq: 28e6, interpolated: false },
    ]);
    expect(workspaceEngineReducer(next, { type: 'undo' }).present.files.files).toEqual(engine.present.files.files);
    expect(workspaceEngineReducer(next, { type: 'undo' }).present.panes.panes).toEqual(engine.present.panes.panes);
    expect(workspaceEngineReducer(next, { type: 'undo' }).present.markers.markers).toEqual([]);

    const edited = applyWorkspacePreset(next.present, { ...application, values: { planned: 28.8e6 }, updateInputs: true });
    expect(edited.state.markers.markers).toMatchObject([{ freq: 28e6 }, { freq: 29e6, interpolated: false }]);
    const retried = applyWorkspacePreset(next.present, application);
    expect(retried.state.layout.paneOrder).toEqual(next.present.layout.paneOrder);
    expect(retried.state.markers.markers).toHaveLength(2);
  });
});
