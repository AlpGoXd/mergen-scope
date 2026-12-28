import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { validateFormValues } from '../domain/plugin-form';
import { startingFormValues } from '../domain/plugin-settings';
import { presetCandidates } from '../domain/workspace/workspace-preset';
import type { BundledMode } from '../plugins/bundled-plugins';
import { useAggregateWorkspace } from '../stores/aggregate-workspace-store';
import { useLayoutModeView } from '../stores/layout-mode-store';
import { usePaneLimit } from '../stores/pane-store';
import { useOptionalPlugins } from '../stores/plugin-store';
import { useUiDispatch, useUiState } from '../stores/ui-store';
import type { FormValues, ModeDefinition, PluginDefinition, PresetDefinition } from '../types/plugin';

interface PresetChoice {
  readonly plugin: PluginDefinition;
  readonly preset: PresetDefinition;
  readonly mode?: ModeDefinition;
}

interface PendingPreset extends PresetChoice {
  readonly values: FormValues;
  readonly bindings: Readonly<Record<string, string>>;
}

const noPlugins: readonly PluginDefinition[] = [];

function presetCards({ plugin, preset }: PresetChoice, settings: FormValues | undefined) {
  return (preset.analyses ?? []).flatMap(({ analysis, trace }) => {
    const definition = plugin.contributes.analyses?.find(item => item.id === analysis);
    return definition ? [{ slot: trace, toolId: `${plugin.id}/${analysis}`, title: definition.title,
      pluginName: plugin.name,
      params: startingFormValues(definition.params ?? {}, { settingsSchema: plugin.settings, settings }) }] : [];
  });
}

export function usePluginWorkspaceMode(startup?: BundledMode) {
  const plugins = useOptionalPlugins();
  const enabled = plugins?.enabled ?? noPlugins;
  const { state, dispatch, historyDispatch, modeApplication } = useAggregateWorkspace();
  const { maxGrid } = usePaneLimit();
  const { focused, setFocused } = useLayoutModeView();
  const { showSidebar, showRightPanel, searchDirection } = useUiState();
  const uiDispatch = useUiDispatch();
  const [pending, setPending] = useState<PendingPreset>();
  const [active, setActive] = useState<{
    choice: PresetChoice & { mode: ModeDefinition };
    key: string;
    values: FormValues;
    validValues: FormValues;
  }>();
  const [deviceSidebarOpen, setDeviceSidebarOpen] = useState<boolean>();
  const [startupError, setStartupError] = useState(false);
  const started = useRef(false);
  const priorView = useRef<{
    focused: boolean; sidebar: boolean; rightPanel: boolean; searchDirection: typeof searchDirection;
  }>(undefined);

  const choices = useMemo(() => enabled.flatMap(plugin =>
    (plugin.contributes.presets ?? []).flatMap((preset): PresetChoice[] => [
      { preset, plugin },
      ...(plugin.contributes.modes ?? []).filter(mode => mode.preset === preset.id).map(mode => ({ mode, preset, plugin })),
    ])), [enabled]);

  const leave = () => {
    if (startup && !startup.fullWorkspace) return;
    historyDispatch({ type: 'leave-mode' });
    setActive(undefined);
    setPending(undefined);
    setDeviceSidebarOpen(undefined);
    const previous = priorView.current;
    priorView.current = undefined;
    if (!previous) return;
    setFocused(previous.focused);
    if (showSidebar !== previous.sidebar) uiDispatch({ type: 'SET', payload: { key: 'showSidebar', value: previous.sidebar } });
    if (showRightPanel !== previous.rightPanel) uiDispatch({ type: 'SET', payload: { key: 'showRightPanel', value: previous.rightPanel } });
    if (searchDirection !== previous.searchDirection) uiDispatch({ type: 'SET', payload: { key: 'searchDirection', value: previous.searchDirection } });
  };

  useEffect(() => {
    if (active && !enabled.includes(active.choice.plugin)) leave();
    if (pending && !enabled.includes(pending.plugin)) setPending(undefined);
  }, [active, pending, enabled]);

  const enter = (choice: PresetChoice & { mode: ModeDefinition }) => {
    const { plugin, preset, mode } = choice;
    const values = startingFormValues(preset.inputs ?? {}, {
      settingsSchema: plugin.settings,
      settings: plugins?.getPluginSettings(plugin),
    });
    const checked = validateFormValues(preset.inputs ?? {}, values);
    if (!checked.ok) return false;
    const key = `${plugin.id}/${mode.id}`;
    const bindings = {};
    priorView.current = { focused, sidebar: showSidebar, rightPanel: showRightPanel, searchDirection };
    setFocused(false);
    historyDispatch({ type: 'enter-mode', application: {
      preset, values: checked.values, bindings, maxGrid, key, cards: presetCards(choice, plugins?.getPluginSettings(plugin)),
    } });
    setActive({ choice, key, values: checked.values, validValues: checked.values });
    return true;
  };

  // A bundled mode is selected once, before the first paint and independently of installed plugins.
  useLayoutEffect(() => {
    if (!startup || started.current) return;
    started.current = true;
    const choice = choices.find(item => item.plugin.id === startup.pluginId && item.mode?.id === startup.modeId);
    if (!choice?.mode || !plugins?.included.has(startup.pluginId) || !enter({ ...choice, mode: choice.mode })) {
      setStartupError(true);
    }
  }, [startup, choices]);

  const apply = ({ plugin, preset, values, bindings }: PendingPreset) => {
    if (active || !enabled.includes(plugin)) return;
    const checked = validateFormValues(preset.inputs ?? {}, values);
    if (!checked.ok) return;
    setPending(undefined);
    historyDispatch({ type: 'finish-pane-session' });
    setFocused(false);
    const cards = presetCards({ plugin, preset }, plugins?.getPluginSettings(plugin));
    dispatch({ slice: 'plugin-preset', application: {
      preset, values: checked.values, bindings, maxGrid, key: `${plugin.id}-${preset.id}`, cards,
    } });
    if (cards.length) uiDispatch({ type: 'SET', payload: { key: 'showRightPanel', value: true } });
  };

  const open = (choice: PresetChoice) => {
    if (active) return;
    if (choice.mode) {
      enter({ ...choice, mode: choice.mode });
      return;
    }
    const options = presetCandidates(state, choice.preset);
    const request = {
      ...choice,
      values: startingFormValues(choice.preset.inputs ?? {}, {
        settingsSchema: choice.plugin.settings,
        settings: plugins?.getPluginSettings(choice.plugin),
      }),
      bindings: {},
    };
    if (Object.values(options).some(items => items.length > 1) || Object.keys(choice.preset.inputs ?? {}).length) setPending(request);
    else apply(request);
  };

  const changeGuide = (values: FormValues) => {
    if (!active || !modeApplication) return;
    const { key, bindings, preset } = modeApplication;
    const checked = validateFormValues(preset.inputs ?? {}, values);
    setActive({ ...active, values, validValues: checked.ok ? checked.values : active.validValues });
    if (checked.ok) historyDispatch({ type: 'update-mode', application: {
      preset, values: checked.values, bindings, maxGrid, key, updateInputs: true, cards: modeApplication.cards,
    } });
  };

  const chooseTrace = (slot: string, id: string) => {
    if (!active || !modeApplication) return;
    const { key, preset } = modeApplication;
    const { validValues } = active;
    const bindings = { ...modeApplication.bindings, [slot]: id };
    historyDispatch({ type: 'update-mode', application: {
      preset, values: validValues, bindings, maxGrid, key, cards: modeApplication.cards,
    } });
  };

  return {
    active, startupError, choices, open, leave, changeGuide, chooseTrace,
    pending, setPending, apply,
    deviceSidebarOpen, setDeviceSidebarOpen,
  };
}
