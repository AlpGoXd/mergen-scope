import { checkWithSignal } from '../../domain/device-runner';
import type { HostDeviceSession } from '../../domain/device-runner';
import { isPlainRecord, validateFormSchema, validatePluginManifest } from '../../domain/plugin-manifest';
import type { PluginManifestResult } from '../../domain/plugin-manifest';
import { validateDeviceReading } from '../../domain/plugin-reading';
import type {
  DeviceContext, DeviceDefinition, DeviceIdentity, DeviceReading, FormSchema, FormValues,
  InstalledPluginRecord, MessageLink, PluginManifestDevice,
} from '../../types/plugin';
import { openSandbox } from './frame';
import { MAX_ERROR_LENGTH, MAX_SOURCE_BYTES, errorText } from './protocol';

const DEVICE_SETUP_TIMEOUT_MS = 30_000;
const CLOSE_TIMEOUT_MS = 1_000;
const HEARTBEAT_INTERVAL_MS = 5_000;
const HEARTBEAT_TIMEOUT_MS = 10_000;

function sourceError(source: string): string | undefined {
  if (source.length > MAX_SOURCE_BYTES || new TextEncoder().encode(source).length > MAX_SOURCE_BYTES) {
    return 'Plugin file must be at most 1 MiB.';
  }
}

const empty = (value: unknown) => value === undefined ? { value } : undefined;

export async function readPluginManifest(source: string): Promise<PluginManifestResult> {
  const invalid = sourceError(source);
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
  if (!isPlainRecord(value)) return undefined;
  const { model, firmware, serialNumber } = value;
  if (typeof model !== 'string' || model.length > 120 || !model.trim()
    || (firmware !== undefined && (typeof firmware !== 'string' || firmware.length > 120))
    || (serialNumber !== undefined && (typeof serialNumber !== 'string' || serialNumber.length > 120))) {
    return undefined;
  }
  return { value: {
    model,
    ...(firmware !== undefined ? { firmware } : {}),
    ...(serialNumber !== undefined ? { serialNumber } : {}),
  } };
}

function decodeReading(value: unknown): { value: DeviceReading } {
  const checked = validateDeviceReading(value);
  if (!checked.ok) throw new Error(checked.reason);
  for (const [key, entry] of Object.entries(checked.reading.network.meta ?? {})) {
    if (key.length > 120 || (typeof entry === 'string' && entry.length > 500)) {
      throw new Error('Plugin reading metadata is too long.');
    }
  }
  return { value: checked.reading };
}

async function connectExternal(
  source: string,
  device: PluginManifestDevice,
  ctx: DeviceContext<null | MessageLink>,
): Promise<HostDeviceSession> {
  const invalid = sourceError(source);
  if (invalid) throw new Error(invalid);
  if (ctx.signal.aborted) throw new Error('Plugin connection was cancelled.');
  let connected = false;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const sandbox = openSandbox(source, {
    link: ctx.link,
    log: ctx.log,
    onFailure(reason) {
      cleanup();
      ctx.onFailure?.(reason);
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
      { op: 'connect', deviceId: device.id, withLink: ctx.link !== null }, decodeSession, DEVICE_SETUP_TIMEOUT_MS,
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
      read: (settings) => sandbox.call({ op: 'read', settings }, decodeReading, readTimeoutMs + 100),
      ...(info.action ? {
        action: (actionId, settings) => sandbox.call({ op: 'action', actionId, settings }, empty, readTimeoutMs),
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

/** Adapt an installed record without running its source. The runner owns each connected session. */
export function externalDevice(record: InstalledPluginRecord, manifestDevice: PluginManifestDevice): DeviceDefinition {
  const stored = record.manifest.contributes.devices.find((device) => device.id === manifestDevice.id);
  if (!stored) throw new Error('Device is missing from the installed plugin manifest.');
  const { id, transport, ...declaration } = stored;
  const deviceId = `${record.manifest.id}/${id}`;
  const source = record.source;
  if (transport.kind === 'none') {
    return { ...declaration, id: deviceId, transport, connect: (ctx: DeviceContext<null>) => connectExternal(source, stored, ctx) };
  }
  return { ...declaration, id: deviceId, transport, connect: (ctx: DeviceContext<MessageLink>) => connectExternal(source, stored, ctx) };
}
