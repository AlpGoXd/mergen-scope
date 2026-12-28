import {
  APP_VERSION, MAX_PARSER_HEAD_BYTES, MAX_PARSER_INPUT_BYTES, PROGRESS_INTERVAL_MS, hasPluginFeature,
} from '../domain/plugin-api';
import { inspectPluginTypedArray } from '../domain/plugin-data-fields';
import { validateFormValues } from '../domain/plugin-form';
import { restoreFormValues } from '../domain/plugin-settings';
import { validateDeviceReading } from '../domain/plugin-reading';
import type { NormalizedPluginData } from '../domain/plugin-reading';
import { validateAnalysisResult, validateDetectResult, validateExportResult, validatePluginProgress } from '../domain/plugin-results';
import type { NormalizedAnalysisResult, PluginProgress, PluginResult } from '../domain/plugin-results';
import type {
  AnalysisInput, ExportInput, ExportResult, FormSchema, FormValues, ParserDetectInput, ParserInput,
  PluginDefinition, PluginSource,
} from '../types/plugin';
import { MAX_BUNDLED_SOURCE_BYTES, MAX_INSTALLED_SOURCE_BYTES, pluginSourceError } from './plugin-source';
import { openSandbox } from './sandbox/frame';
import { INPUT_WIRE_NODES, MAX_LOG_LENGTH, PLUGIN_CALL_TIMEOUTS, makeWireCopy } from './sandbox/protocol';
import type { Call, NonDeviceOperation } from './sandbox/protocol';

type RunRequest = Extract<Call, { op: NonDeviceOperation }>;
type Sandbox = ReturnType<typeof openSandbox>;
type Decode<T> = (value: unknown) => { readonly value: T };

export interface PluginCallOptions {
  readonly signal?: AbortSignal;
  /** Parse only: the user accepted an input over MAX_PARSER_INPUT_BYTES. */
  readonly allowLargeInput?: boolean;
  /** Current plugin settings passed as read-only `ctx.settings`. */
  readonly pluginSettings?: FormValues;
  /** Receives validated progress and undefined when the operation ends. */
  readonly onProgress?: (progress: PluginProgress | undefined) => void;
}

export interface PluginRunner {
  detect(id: string, input: ParserDetectInput, options?: PluginCallOptions): Promise<boolean>;
  parse(id: string, input: ParserInput, options?: PluginCallOptions): Promise<NormalizedPluginData>;
  compute(id: string, input: AnalysisInput, params: FormValues, options?: PluginCallOptions): Promise<NormalizedAnalysisResult>;
  export(id: string, input: ExportInput, options: FormValues, callOptions?: PluginCallOptions): Promise<ExportResult>;
  dispose(): void;
}

interface WorkerSlot {
  readonly owner: object;
  readonly sandbox: Sandbox;
  idle?: ReturnType<typeof setTimeout>;
  log?: (text: string) => void;
}

const MAX_WORKERS = 4;
const ANALYSIS_IDLE_MS = 30_000;
const CANCELLED = 'Plugin operation cancelled.';
const slots = new Set<WorkerSlot>();
const slotListeners = new Set<() => void>();
const activeRunners = new Map<string, Set<PluginRunner>>();
const externalSources = new WeakMap<PluginDefinition, { readonly record: PluginSource; readonly maxBytes: number }>();

/** Associate a registry definition with its external source. */
export function bindExternalPlugin(definition: PluginDefinition, record: PluginSource, maxBytes: number): void {
  externalSources.set(definition, { record, maxBytes });
}

/** Call on disable, removal or replacement. New definitions can open new runners. */
export function stopPluginRunners(id: string): void {
  for (const runner of activeRunners.get(id) ?? []) runner.dispose();
}

function closeSlot(slot: WorkerSlot): void {
  clearTimeout(slot.idle);
  slot.sandbox.dispose();
  if (slots.delete(slot)) for (const notify of slotListeners) notify();
}

function waitForSlot(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      slotListeners.delete(available);
      signal.removeEventListener('abort', cancel);
    };
    const available = () => { cleanup(); resolve(); };
    const cancel = () => { cleanup(); reject(new Error(CANCELLED)); };
    slotListeners.add(available);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
  });
}

function validBytes(bytes: unknown, max: number, label: string): void {
  const view = inspectPluginTypedArray(bytes);
  if (view?.tag !== 'Uint8Array') throw new Error(`${label} must be a Uint8Array.`);
  if (view.bytes > max) throw new Error(`${label} may contain at most ${max} bytes.`);
}

function copyCall(request: RunRequest, transfer: Transferable[]): RunRequest {
  // Input budgets include bounded envelope overhead in addition to the supplied bytes.
  const budget = request.op === 'detect' ? MAX_PARSER_HEAD_BYTES + 4096
    : request.op === 'parse' ? Math.max(MAX_PARSER_INPUT_BYTES, request.input.bytes.byteLength) + 4096
      : 128 * 1024 * 1024;
  const copy = makeWireCopy(budget, undefined, INPUT_WIRE_NODES);
  return copy(request, false, (buffer) => transfer.push(buffer)) as RunRequest;
}

function checked<T>(result: PluginResult<T>): { value: T } {
  if (!result.ok) throw new Error(result.reason);
  return { value: result.value };
}

function checkedReading(value: unknown): { value: NormalizedPluginData } {
  const result = validateDeviceReading(value);
  if (!result.ok) throw new Error(result.reason);
  return { value: result.reading };
}

function settings(schema: FormSchema | undefined, values: FormValues): FormValues {
  const result = validateFormValues(schema ?? {}, values);
  if (!result.ok) throw new Error(Object.values(result.errors).join(' '));
  return result.values;
}

/** Run enabled plugin contributions using local or namespaced IDs. Dispose when the caller releases the runner. */
export function openPluginRunner(
  record: PluginSource | PluginDefinition,
  { log = () => {}, getSettings }: { readonly log?: (text: string) => void; readonly getSettings?: () => FormValues } = {},
): PluginRunner {
  const binding = 'source' in record
    ? { record, maxBytes: 'installedAt' in record ? MAX_INSTALLED_SOURCE_BYTES : MAX_BUNDLED_SOURCE_BYTES }
    : externalSources.get(record);
  const external = binding?.record;
  const builtin = 'contributes' in record && !external ? record : undefined;
  const declaration = external?.manifest ?? builtin;
  if (!declaration) throw new Error('Plugin declaration is missing.');
  const { id: pluginId, contributes, settings: settingsSchema } = declaration;
  const owner = {};
  const lifetime = new AbortController();

  function pluginSettings(options?: PluginCallOptions): FormValues {
    return restoreFormValues(settingsSchema ?? {}, options?.pluginSettings ?? getSettings?.());
  }

  function contributionId(id: string): string {
    const prefix = `${pluginId}/`;
    return id.startsWith(prefix) ? id.slice(prefix.length) : id;
  }

  function parser(id: string, fileName: string) {
    const entry = contributes.parsers?.find((item) => item.id === id);
    if (!entry) throw new Error('Parser is missing from the plugin.');
    if (!entry.extensions.some((extension) => fileName.toLowerCase().endsWith(extension.toLowerCase()))) {
      throw new Error('The file extension does not match the parser.');
    }
    return entry;
  }

  async function acquire(source: string, signal: AbortSignal): Promise<WorkerSlot> {
    while (!signal.aborted) {
      const warm = [...slots].find((slot) => slot.idle !== undefined && slot.owner === owner);
      if (warm) {
        clearTimeout(warm.idle);
        warm.idle = undefined;
        return warm;
      }
      if (slots.size >= MAX_WORKERS) {
        const idle = [...slots].find((slot) => slot.idle !== undefined);
        if (idle) closeSlot(idle);
        else {
          await waitForSlot(signal);
          continue;
        }
      }
      let slot: WorkerSlot | undefined;
      const sandbox = openSandbox(source, {
        link: null,
        log: (message) => slot?.log?.(message),
        onFailure: () => { if (slot) closeSlot(slot); },
      });
      slot = { owner, sandbox };
      slots.add(slot);
      return slot;
    }
    throw new Error(CANCELLED);
  }

  async function execute<T>(request: RunRequest, decode: Decode<T>, callbacks?: PluginCallOptions): Promise<T> {
    const signal = callbacks?.signal ? AbortSignal.any([lifetime.signal, callbacks.signal]) : lifetime.signal;
    if (signal.aborted) throw new Error(CANCELLED);
    const registered = activeRunners.get(pluginId) ?? new Set();
    activeRunners.set(pluginId, registered);
    registered.add(runner);
    let lastProgress = -Infinity;
    let reportedProgress = false;
    let running = true;
    const progress = (value: PluginProgress) => {
      const now = performance.now();
      if (!running || signal.aborted || now - lastProgress < PROGRESS_INTERVAL_MS) return;
      lastProgress = now;
      reportedProgress = true;
      callbacks?.onProgress?.(value);
    };
    try {
      if (binding) {
        const invalid = pluginSourceError(binding.record.source, binding.maxBytes);
        if (invalid) throw new Error(invalid);
        const slot = await acquire(binding.record.source, signal);
        slot.log = log;
        let keepWarm = false;
        try {
          if (signal.aborted) throw new Error(CANCELLED);
          const transfer: Transferable[] = [];
          const input = copyCall(request, transfer);
          const output = await slot.sandbox.call(input, decode, PLUGIN_CALL_TIMEOUTS[request.op], signal, progress, transfer);
          keepWarm = request.op === 'compute' && !signal.aborted && slot.sandbox.isIdle();
          return output;
        } finally {
          slot.log = undefined;
          if (keepWarm) {
            slot.idle = setTimeout(() => closeSlot(slot), ANALYSIS_IDLE_MS);
            for (const notify of slotListeners) notify();
          } else closeSlot(slot);
        }
      }
      const input = copyCall(request, []);
      return await new Promise<T>((resolve, reject) => {
        const controller = new AbortController();
        const cancel = () => {
          controller.abort();
          reject(new Error(CANCELLED));
        };
        const timeout = PLUGIN_CALL_TIMEOUTS[request.op];
        const timer = setTimeout(() => {
          controller.abort();
          reject(new Error(`Plugin ${request.op} timed out after ${timeout} ms.`));
        }, timeout);
        const context = {
          appVersion: APP_VERSION,
          has: hasPluginFeature,
          signal: controller.signal,
          settings: Object.freeze({ ...(input.pluginSettings ?? {}) }),
          log: (message: string) => { if (running && typeof message === 'string') log(message.slice(0, MAX_LOG_LENGTH)); },
          setProgress(fraction: number | null, text?: string) {
            const value = validatePluginProgress(fraction, text);
            if (value) progress(value);
          },
        };
        signal.addEventListener('abort', cancel, { once: true });
        void Promise.resolve().then(async () => {
          if (controller.signal.aborted) return;
          const id = input.contributionId;
          let result: unknown;
          switch (input.op) {
            case 'detect':
              result = await (builtin?.contributes.parsers?.find((item) => item.id === id)?.detect?.(input.input, context) ?? true);
              break;
            case 'parse':
              result = await builtin?.contributes.parsers?.find((item) => item.id === id)?.parse(input.input, context);
              break;
            case 'compute':
              result = await builtin?.contributes.analyses?.find((item) => item.id === id)?.compute(input.input, input.settings, context);
              break;
            case 'export':
              result = await builtin?.contributes.exporters?.find((item) => item.id === id)?.export(input.input, input.settings, context);
          }
          if (!controller.signal.aborted) resolve(decode(result).value);
        }).catch(reject).finally(() => {
          clearTimeout(timer);
          signal.removeEventListener('abort', cancel);
        });
        controller.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', cancel);
        }, { once: true });
      });
    } finally {
      running = false;
      if (reportedProgress) callbacks?.onProgress?.(undefined);
    }
  }

  const runner: PluginRunner = {
    async detect(id, input, options) {
      const local = contributionId(id);
      const entry = parser(local, input.fileName);
      validBytes(input.head, MAX_PARSER_HEAD_BYTES, 'Parser header');
      if (lifetime.signal.aborted || options?.signal?.aborted) throw new Error(CANCELLED);
      if (!entry.detect) return true;
      return execute({ op: 'detect', contributionId: local, input, pluginSettings: pluginSettings(options) }, (value) => checked(validateDetectResult(value)), options);
    },
    async parse(id, input, options) {
      const local = contributionId(id);
      parser(local, input.fileName);
      validBytes(input.bytes, options?.allowLargeInput ? Number.MAX_SAFE_INTEGER : MAX_PARSER_INPUT_BYTES, 'Parser input');
      return execute({ op: 'parse', contributionId: local, input, pluginSettings: pluginSettings(options) }, checkedReading, options);
    },
    async compute(id, input, params, options) {
      const local = contributionId(id);
      const entry = contributes.analyses?.find((item) => item.id === local);
      if (!entry) throw new Error('Analysis is missing from the plugin.');
      return execute({ op: 'compute', contributionId: local, input, settings: settings(entry.params, params), pluginSettings: pluginSettings(options) },
        (value) => checked(validateAnalysisResult(value)), options);
    },
    async export(id, input, values, options) {
      const local = contributionId(id);
      const entry = contributes.exporters?.find((item) => item.id === local);
      if (!entry) throw new Error('Exporter is missing from the plugin.');
      return execute({ op: 'export', contributionId: local, input, settings: settings(entry.options, values), pluginSettings: pluginSettings(options) },
        (value) => checked(validateExportResult(value)), options);
    },
    dispose() {
      lifetime.abort();
      for (const slot of slots) if (slot.owner === owner) closeSlot(slot);
      const registered = activeRunners.get(pluginId);
      registered?.delete(runner);
      if (registered?.size === 0) activeRunners.delete(pluginId);
    },
  };
  return runner;
}
