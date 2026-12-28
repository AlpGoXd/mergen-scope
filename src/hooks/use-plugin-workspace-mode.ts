import { useEffect, useMemo, useRef, useState } from 'react';
import { defaultFormValues, validateFormValues } from '../domain/plugin-form';
import { presetBindings, presetCandidates } from '../domain/workspace/workspace-preset';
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
  readonly retry?: boolean;
}

const noPlugins: readonly PluginDefinition[] = [];

export function usePluginWorkspaceMode() {
  const enabled = useOptionalPlugins()?.enabled ?? noPlugins;
  const { state, dispatch, historyDispatch } = useAggregateWorkspace();
  const { maxGrid } = usePaneLimit();
  const { focused, setFocused } = useLayoutModeView();
  const { showSidebar, showRightPanel, searchDirection } = useUiState();
  const uiDispatch = useUiDispatch();
  const [pending, setPending] = useState<PendingPreset>();
  const [active, setActive] = useState<{
    choice: PresetChoice & { mode: ModeDefinition };
    key: string;
    values: FormValues;
    bindings: Readonly<Record<string, string>>;
  }>();
  const [deviceSidebarOpen, setDeviceSidebarOpen] = useState<boolean>();
  const priorView = useRef<{
    focused: boolean; sidebar: boolean; rightPanel: boolean; paneId: string | null; searchDirection: typeof searchDirection;
  }>(undefined);
  const priorApplications = useRef(new WeakMap<ModeDefinition, { identity: object | undefined; key: string }>());

  const choices = useMemo(() => enabled.flatMap(plugin =>
    (plugin.contributes.presets ?? []).flatMap((preset): PresetChoice[] => [
      { preset, plugin },
      ...(plugin.contributes.modes ?? []).filter(mode => mode.preset === preset.id).map(mode => ({ mode, preset, plugin })),
    ])), [enabled]);

  const leave = () => {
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
    if (previous.paneId !== state.panes.activePaneId && state.panes.panes.some(pane => pane.id === previous.paneId)) {
      historyDispatch({ type: 'change', record: false,
        command: { slice: 'panes', action: { type: 'SET_ACTIVE_PANE', payload: previous.paneId } } });
    }
  };

  useEffect(() => {
    if (active && !enabled.includes(active.choice.plugin)) leave();
    if (pending && !enabled.includes(pending.plugin)) setPending(undefined);
  }, [active, pending, enabled]);

  const apply = ({ plugin, preset, mode, values, bindings }: PendingPreset) => {
    if (!enabled.includes(plugin)) return;
    const checked = validateFormValues(preset.inputs ?? {}, values);
    if (!checked.ok) return;
    setPending(undefined);
    const previous = mode && priorApplications.current.get(mode);
    const key = previous && previous.identity === state.workspaceIdentity ? previous.key : crypto.randomUUID();
    const resolved = presetBindings(presetCandidates(state, preset), bindings);
    if (mode) {
      if (!active) priorView.current = {
        focused, sidebar: showSidebar, rightPanel: showRightPanel, paneId: state.panes.activePaneId, searchDirection,
      };
      priorApplications.current.set(mode, { identity: state.workspaceIdentity, key });
      setActive({ choice: { plugin, preset, mode }, key, values: checked.values, bindings: resolved });
    }
    historyDispatch({ type: 'finish-pane-session' });
    setFocused(false);
    dispatch({ slice: 'plugin-preset', application: { preset, values: checked.values, bindings: resolved, maxGrid, key } });
  };

  const open = (choice: PresetChoice, retry = false) => {
    const options = presetCandidates(state, choice.preset);
    const request = {
      ...choice,
      values: (retry ? active?.values : undefined) ?? defaultFormValues(choice.preset.inputs ?? {}),
      bindings: (retry ? active?.bindings : undefined) ?? {},
      retry,
    };
    if (Object.values(options).some(items => items.length > 1)
      || (!choice.mode && Object.keys(choice.preset.inputs ?? {}).length)) setPending(request);
    else apply(request);
  };

  const changeGuide = (values: FormValues) => {
    if (!active) return;
    setActive({ ...active, values });
    const { preset } = active.choice;
    const checked = validateFormValues(preset.inputs ?? {}, values);
    if (checked.ok) dispatch({ slice: 'plugin-preset', application: {
      preset, values: checked.values, bindings: active.bindings, maxGrid, key: active.key, updateInputs: true,
    } });
  };

  return {
    active: active && enabled.includes(active.choice.plugin) ? active : undefined,
    choices, open, leave, changeGuide,
    pending, setPending, apply,
    deviceSidebarOpen, setDeviceSidebarOpen,
  };
}
