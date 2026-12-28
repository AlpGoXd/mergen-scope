import { checkWithSignal } from '../../domain/device-runner';
import type { HostDeviceSession } from '../../domain/device-runner';
import { isPlainRecord, validateFormSchema, validatePluginManifest } from '../../domain/plugin-manifest';
import type { PluginManifestResult } from '../../domain/plugin-manifest';
import { skippedReading, validateDeviceIdentity, validateDeviceReading } from '../../domain/plugin-reading';
import type {
  DeviceContext, DeviceDefinition, DeviceIdentity, DeviceReading, FormSchema, FormValues,
  MessageLink, PluginManifestDevice, PluginSource, SerialLink, SkippedReading,
} from '../../types/plugin';
import { rawSerialLink } from '../links/serial-link';
import { pluginSourceError } from '../plugin-source';
import { openSandbox } from './frame';
import { MAX_ERROR_LENGTH, errorText } from './protocol';

const DEVICE_SETUP_TIMEOUT_MS = 30_000;
const CLOSE_TIMEOUT_MS = 1_000;
const HEARTBEAT_INTERVAL_MS = 5_000;
const HEARTBEAT_TIMEOUT_MS = 10_000;

const empty = (value: unknown) => value === undefined ? { value } : undefined;

export async function readPluginManifest(source: string, maxBytes: number): Promise<PluginManifestResult> {
  const invalid = pluginSourceError(source, maxBytes);
  if (invalid) return { ok: false, reason: invalid };
  try {
    const sandbox = openSandbox(source, { link: null, log() {}, onFailure() {} });
    try {
      return await sandbox.call({ op: 'manifest' }, (value) => ({ value: validatePluginManifest(value) }));
    } finally {
      sandbox.dispose();
    }
  } catch (error) {
    return { ok: false, reason: errorText(error) };
  }
}

function decodeSession(value: unknown): { value: { panel?: FormSchema; check: boolean; action: boolean } } | undefined {
  if (!isPlainRecord(value) || typeof value.check !== 'boolean' || typeof value.action !== 'boolean') return undefined;
  const checkedPanel = value.panel === undefined ? undefined : validateFormSchema(value.panel);
  if (checkedPanel && !checkedPanel.ok) throw new Error(checkedPanel.reason);
  return {
    value: {
      check: value.check,
      action: value.action,
      ...(checkedPanel ? { panel: checkedPanel.schema } : {}),
    },
  };
}

function decodeIdentity(value: unknown): { value: DeviceIdentity } | undefined {
  const identity = validateDeviceIdentity(value);
  return identity ? { value: identity } : undefined;
}

function decodeReading(value: unknown): { value: DeviceReading | SkippedReading } {
  const skipped = skippedReading(value);
  if (skipped) return { value: skipped };
  const checked = validateDeviceReading(value);
  if (!checked.ok) throw new Error(checked.reason);
  return { value: checked.reading };
}

async function connectExternal(
  source: string,
  maxBytes: number,
  device: PluginManifestDevice,
  ctx: DeviceContext<null | MessageLink | SerialLink>,
): Promise<HostDeviceSession> {
  const invalid = pluginSourceError(source, maxBytes);
  if (invalid) throw new Error(invalid);
  if (ctx.signal.aborted) throw new Error('Plugin connection was cancelled.');
  let connected = false;
  const serial = ctx.link && 'readUntil' in ctx.link ? ctx.link : undefined;
  // The worker builds lines and blocks itself, from the port's bytes.
  const link = serial ? rawSerialLink(serial) ?? null : ctx.link && 'send' in ctx.link ? ctx.link : null;
  const binary = serial !== undefined || (device.transport.kind === 'websocket' && device.transport.binary === true);
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const sandbox = openSandbox(source, {
    link,
    binary,
    log: ctx.log,
    onFailure(reason) {
      cleanup();
      ctx.onFailure(reason);
    },
    onProgress({ fraction, text }) {
      ctx.setProgress(fraction, text);
    },
    onPartialReading(value, endX) {
      // Unchecked worker data: the runner validates both arguments before use.
      ctx.setPartialReading(value as DeviceReading, endX as number | undefined);
    },
    onReadouts(values) {
      ctx.setReadouts(values);
    },
    onSettings(values) {
      ctx.setSettings(values);
    },
    onPanel(panel) {
      ctx.setPanel(panel);
    },
  });

  function cleanup(): void {
    clearInterval(heartbeat);
    ctx.signal.removeEventListener('abort', cancel);
    sandbox.dispose();
  }

  function cancel(): void {
    clearInterval(heartbeat);
    sandbox.abort();
    // During connect there is no session for the runner to close.
    if (!connected) cleanup();
  }

  ctx.signal.addEventListener('abort', cancel, { once: true });
  try {
    const info = await sandbox.call(
      { op: 'connect', deviceId: device.id, withLink: link !== null, binary, ...(serial ? { serial: serial.info } : {}), pluginSettings: ctx.settings }, decodeSession, DEVICE_SETUP_TIMEOUT_MS,
    );
    if (ctx.signal.aborted) throw new Error('Plugin connection was cancelled.');
    connected = true;
    heartbeat = setInterval(() => {
      if (!sandbox.isIdle()) return;
      void sandbox.call({ op: 'ping' }, empty, HEARTBEAT_TIMEOUT_MS).catch(() => {
        if (!ctx.signal.aborted) sandbox.fail('Plugin worker stopped responding.');
      });
    }, HEARTBEAT_INTERVAL_MS);

    const check = (settings: FormValues, signal?: AbortSignal) =>
      sandbox.call({ op: 'check', settings }, (value) => {
        if (value === null) return { value };
        return typeof value === 'string' ? { value: value.slice(0, MAX_ERROR_LENGTH) } : undefined;
      }, 2_100, signal);
    const readTimeoutMs = device.readTimeoutMs ?? 30_000;

    return {
      ...(info.panel !== undefined ? { panel: info.panel } : {}),
      identify: () => sandbox.call({ op: 'identify' }, decodeIdentity, DEVICE_SETUP_TIMEOUT_MS),
      ...(info.check ? { check, [checkWithSignal]: check } : {}),
      // Leave the runner's read timer in charge of reporting a read timeout.
      read: (settings, { signal }) => sandbox.call(
        { op: 'read', settings }, decodeReading, readTimeoutMs + 100, undefined, undefined, undefined, signal,
      ),
      // The runner's action timer reports the timeout, as for reads.
      ...(info.action ? {
        action: (actionId, settings) => sandbox.call({ op: 'action', actionId, settings }, empty, readTimeoutMs + 100),
      } : {}),
      async close() {
        try {
          await sandbox.call({ op: 'close' }, empty, CLOSE_TIMEOUT_MS);
        } finally {
          cleanup();
        }
      },
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}

/** Adapt external source without running it. The runner owns each connected session. */
export function externalDevice(record: PluginSource, manifestDevice: PluginManifestDevice, maxBytes: number): DeviceDefinition {
  const stored = record.manifest.contributes.devices?.find((device) => device.id === manifestDevice.id);
  if (!stored) throw new Error('Device is missing from the installed plugin manifest.');
  const { id, transport, ...declaration } = stored;
  const deviceId = `${record.manifest.id}/${id}`;
  const source = record.source;
  if (transport.kind === 'none') {
    return { ...declaration, id: deviceId, transport, connect: (ctx: DeviceContext<null>) => connectExternal(source, maxBytes, stored, ctx) };
  }
  if (transport.kind === 'serial') {
    return { ...declaration, id: deviceId, transport, connect: (ctx: DeviceContext<SerialLink>) => connectExternal(source, maxBytes, stored, ctx) };
  }
  return { ...declaration, id: deviceId, transport, connect: (ctx: DeviceContext<MessageLink>) => connectExternal(source, maxBytes, stored, ctx) };
}
