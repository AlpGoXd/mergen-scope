import type { PluginDefinition, AnalysisInput, FormValues } from '../../types/plugin';
import type { PluginRunner } from '../../plugins/plugin-runner';
import type { NormalizedAnalysisResult, PluginProgress } from '../plugin-results';

const SETTLE_MS = 150;
const LIVE_INTERVAL_MS = 1000;

export interface PluginAnalysisStatus {
  readonly busy?: boolean;
  readonly progress?: PluginProgress;
  readonly reason?: string;
}

export interface PluginAnalysisPlan {
  readonly id: string;
  readonly plugin: PluginDefinition;
  readonly analysisId: string;
  readonly params: FormValues;
  readonly live: boolean;
  /** A stable fingerprint for the settings and source identity. */
  readonly controls: string;
  /** The immutable sample arrays and any network used by this run. */
  readonly data: readonly unknown[];
  readonly view: string;
  readonly input: () => AnalysisInput;
}

interface PendingRun {
  plan: PluginAnalysisPlan;
  timer?: ReturnType<typeof setTimeout>;
  running?: AbortController;
  /** A newer live sample waits for the running calculation instead of stopping it. */
  queued?: boolean;
  lastStart: number;
}

/** Owns settling, live sampling and one runner per plugin for this workspace. */
export function createPluginAnalysisCompute(
  open: (plugin: PluginDefinition) => PluginRunner,
  publish: (id: string, status: PluginAnalysisStatus, result?: NormalizedAnalysisResult) => void,
) {
  const runners = new Map<PluginDefinition, PluginRunner>();
  const cards = new Map<string, PendingRun>();
  let workspace: object | undefined;

  function cancel(run: PendingRun) {
    clearTimeout(run.timer);
    run.timer = undefined;
    run.queued = false;
    run.running?.abort();
    run.running = undefined;
  }

  function dispose() {
    for (const run of cards.values()) cancel(run);
    cards.clear();
    for (const runner of runners.values()) runner.dispose();
    runners.clear();
  }

  async function start(run: PendingRun) {
    run.timer = undefined;
    if (run.running) {
      run.queued = true;
      return;
    }
    const active = new AbortController();
    run.running = active;
    run.lastStart = Date.now();
    const { id, plugin, analysisId, params, input } = run.plan;
    try {
      let runner = runners.get(plugin);
      if (!runner) {
        runner = open(plugin);
        runners.set(plugin, runner);
      }
      const result = await runner.compute(analysisId, input(), params, {
        signal: active.signal,
        onProgress: progress => {
          if (!active.signal.aborted && progress) publish(id, { busy: true, progress });
        },
      });
      if (!active.signal.aborted) publish(id, run.timer === undefined && !run.queued ? {} : { busy: true }, result);
    } catch (error) {
      if (!active.signal.aborted) publish(id, { reason: error instanceof Error ? error.message : 'Plugin analysis failed.' });
    } finally {
      if (run.running === active) {
        run.running = undefined;
        if (run.queued) {
          run.queued = false;
          void start(run);
        }
      }
    }
  }

  function sync(identity: object | undefined, plans: readonly PluginAnalysisPlan[]) {
    if (workspace !== identity) {
      dispose();
      workspace = identity;
    }
    const wanted = new Set(plans.map(plan => plan.id));
    const needed = new Set(plans.map(plan => plan.plugin));
    for (const [id, run] of cards) {
      if (wanted.has(id)) continue;
      cancel(run);
      cards.delete(id);
      publish(id, {});
    }
    for (const [plugin, runner] of runners) {
      if (needed.has(plugin)) continue;
      runner.dispose();
      runners.delete(plugin);
    }
    for (const plan of plans) {
      const previous = cards.get(plan.id);
      const run = previous ?? { plan, lastStart: -Infinity };
      const old = run.plan;
      const changedData = old.data.length !== plan.data.length || old.data.some((item, index) => item !== plan.data[index]);
      const changedControls = !previous || old.controls !== plan.controls || old.plugin !== plan.plugin || old.live !== plan.live;
      const changedView = old.view !== plan.view;
      if (!changedData && !changedControls && !changedView) continue;
      run.plan = plan;
      cards.set(plan.id, run);
      // A live reading can also move markers and resize the automatic range.
      // Treat those changes as part of the same sample.
      const sampled = plan.live && changedData && !changedControls;
      if (sampled && (run.timer !== undefined || run.queued)) continue;
      if (!sampled) cancel(run);
      const delay = plan.live ? Math.max(SETTLE_MS, run.lastStart + LIVE_INTERVAL_MS - Date.now()) : SETTLE_MS;
      run.timer = setTimeout(() => {
        if (!run.running) publish(plan.id, { busy: true });
        void start(run);
      }, delay);
      if (!sampled || !run.running) publish(plan.id, { busy: true });
    }
  }

  return { sync, dispose };
}
