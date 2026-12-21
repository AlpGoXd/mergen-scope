// ============================================================================
// Mergen Scope — Device Plugin Contract Types
// ============================================================================
// Public contract implemented by built-in and external device plugins.
// Keep this file React-free and types-only.
// ============================================================================

/** Real and imaginary component arrays for one S-parameter over frequency. */
export interface PluginComplexArray {
  readonly re: readonly number[];
  readonly im: readonly number[];
}

/** Complex S-parameter network data returned by a device plugin. */
export interface PluginNetwork {
  /** Human-readable name for the measurement (1 to 120 characters). */
  readonly name: string;
  /** Number of network ports (1 to 4). */
  readonly ports: number;
  /** Reference impedance in ohms (positive finite number). */
  readonly z0: number;
  /** Strictly increasing non-negative frequencies in Hz (2 to 20,001 points). */
  readonly freqHz: readonly number[];
  /** Keyed 'S11', 'S21', ...; a missing key means not measured. */
  readonly s: Readonly<Record<string, PluginComplexArray>>;
  /** Optional key-value metadata (up to 50 string or finite number entries). */
  readonly meta?: Readonly<Record<string, string | number>>;
}

/** A single reading returned by a device session. */
export interface DeviceReading {
  readonly kind: 'network';
  readonly network: PluginNetwork;
}

/** A single scalar value stored in a device form. */
export type FormValue = number | string | boolean;

/** Map of form field IDs to their current values. */
export type FormValues = Readonly<Record<string, FormValue>>;

/** A value shown in a `readout` field: text up to 120 characters, a finite number, or true/false. */
export type ReadoutValue = string | number | boolean;

/** Declarative field descriptor rendered by the host for a device panel. */
export type FormField =
  | {
      readonly kind: 'number';
      readonly title: string;
      readonly help?: string;
      readonly defaultValue: number;
      readonly unit?: string;
      readonly min?: number;
      readonly max?: number;
      readonly step?: number;
      readonly integer?: boolean;
    }
  | {
      readonly kind: 'frequency';
      readonly title: string;
      readonly help?: string;
      /** Default frequency in Hz. */
      readonly defaultValue: number;
      /** Minimum frequency in Hz. */
      readonly min?: number;
      /** Maximum frequency in Hz. */
      readonly max?: number;
    }
  | {
      readonly kind: 'choice';
      readonly title: string;
      readonly help?: string;
      readonly defaultValue: string;
      readonly options: readonly string[];
    }
  | {
      readonly kind: 'boolean';
      readonly title: string;
      readonly help?: string;
      readonly defaultValue: boolean;
    }
  | {
      /** Read-only value published by the session with `ctx.setReadouts`; never sent as a setting. */
      readonly kind: 'readout';
      readonly title: string;
      readonly help?: string;
      readonly unit?: string;
    }
  | {
      readonly kind: 'action';
      readonly title: string;
      readonly help?: string;
      /** When true, the host asks the user to confirm before running the action. */
      readonly danger?: boolean;
    };

/** Schema of controls, readouts, and actions for a device panel. */
export type FormSchema = Readonly<Record<string, FormField>>;

/** USB vendor/product filter used to match a serial device. */
export interface SerialDeviceMatch {
  readonly usbVendorId: number;
  readonly usbProductId?: number;
}

/** Transport mechanism requested by a device definition. */
export type DeviceTransport =
  | { readonly kind: 'none' }
  | { readonly kind: 'serial'; readonly match: readonly SerialDeviceMatch[] }
  | {
      /** Host only ever connects to the loopback address. */
      readonly kind: 'websocket';
      readonly defaultPort: number;
    };

/** Options for sending a shell-style command on a serial link. */
export interface SerialCommandOptions {
  readonly prompt?: string;
  readonly expectEcho?: boolean;
  readonly timeoutMs?: number;
  readonly maxLines?: number;
}

/** Host-managed serial connection provided to serial device plugins. */
export interface SerialLink {
  /** Send raw text or bytes. */
  write(data: string | Uint8Array): Promise<void>;
  /** Read one line (without the line ending). Rejects on timeout or disconnect. */
  readLine(options?: { readonly timeoutMs?: number }): Promise<string>;
  /**
   * Shell-style command: send `command\r`, wait for its echo, collect lines until
   * the prompt. Covers NanoVNA and TinySA style firmware.
   */
  command(command: string, options?: SerialCommandOptions): Promise<string[]>;
  readonly info: { readonly usbVendorId?: number; readonly usbProductId?: number };
}

/** Host-managed bidirectional message link (e.g. loopback WebSocket bridge). */
export interface MessageLink {
  send(message: unknown): Promise<void>;
  receive(options?: { readonly timeoutMs?: number }): Promise<unknown>;
}

/** Context passed to `DeviceDefinition.connect` by the host. */
export interface DeviceContext<Link = null | SerialLink | MessageLink> {
  readonly link: Link;
  /** Aborted when the user disconnects or a read times out. */
  readonly signal: AbortSignal;
  /** Append a diagnostic line to the device panel log. */
  log(message: string): void;
  /** Report a fatal background failure to the host, even when no session call is pending. */
  onFailure?(reason: string): void;
  /**
   * Publish values for the panel's `readout` fields, for example `{ temperature: 23.5 }`.
   * Keys not listed keep their value; `null` clears one. Every key must be a readout field of
   * the active panel. Values shown before the device is ready are kept until the panel is known.
   * Optional so plugins can call `ctx.setReadouts?.(…)` and still run on Mergen Scope 0.7.0.
   */
  setReadouts?(values: Readonly<Record<string, ReadoutValue | null>>): void;
}

/** Identity information reported by a connected device. */
export interface DeviceIdentity {
  readonly model: string;
  readonly firmware?: string;
  readonly serialNumber?: string;
}

/** Active connection session to a device. */
export interface DeviceSession {
  /** Confirm the connected hardware/instrument and return its identity. */
  identify(): Promise<DeviceIdentity>;
  /** Optional dynamic panel replacing the definition's panel once connected. */
  readonly panel?: FormSchema;
  /** Cross-field check called after validateFormValues. Returns null if valid, or an error string. */
  check?(settings: FormValues): string | null | Promise<string | null>;
  /** Take a single reading using the validated panel settings. */
  read(settings: FormValues): Promise<DeviceReading>;
  /**
   * Optional handler for `action` buttons defined in the panel. The host calls it only with
   * settings that passed validation and `check`, never during a read or another action, and
   * with the same deadline as `read`. Without it, action buttons stay disabled.
   */
  action?(id: string, settings: FormValues): Promise<void>;
  /** Close the session and release any device resources. */
  close(): Promise<void>;
}

interface DeviceDefinitionBase {
  readonly id: string;
  readonly name: string;
  readonly note?: string;
  readonly panel?: FormSchema;
  /** Deadline in milliseconds for reads and actions (1,000 to 600,000). Defaults to 30 seconds. */
  readonly readTimeoutMs?: number;
}

/** Discriminated on `transport.kind` so `ctx.link` is narrowed in `connect(ctx)` without casts. */
export type DeviceDefinition =
  | (DeviceDefinitionBase & {
      readonly transport: { readonly kind: 'none' };
      connect(ctx: DeviceContext<null>): Promise<DeviceSession>;
    })
  | (DeviceDefinitionBase & {
      readonly transport: { readonly kind: 'serial'; readonly match: readonly SerialDeviceMatch[] };
      connect(ctx: DeviceContext<SerialLink>): Promise<DeviceSession>;
    })
  | (DeviceDefinitionBase & {
      readonly transport: { readonly kind: 'websocket'; readonly defaultPort: number };
      connect(ctx: DeviceContext<MessageLink>): Promise<DeviceSession>;
    });

/** Capabilities contributed by a plugin. */
export interface PluginContributions {
  readonly devices?: readonly DeviceDefinition[];
}

/** Top-level plugin manifest and contribution entry point. */
export interface PluginDefinition {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly apiVersion: 1;
  readonly author: string;
  readonly description: string;
  readonly contributes: PluginContributions;
}

/** Declarative subset of an external device, validated before installation. */
export interface PluginManifestDevice extends DeviceDefinitionBase {
  readonly transport: Extract<DeviceTransport, { readonly kind: 'none' | 'websocket' }>;
}

/** Data-only copy of the supported external plugin declaration. */
export interface PluginManifest extends Omit<PluginDefinition, 'contributes'> {
  readonly contributes: { readonly devices: readonly PluginManifestDevice[] };
}

/** External source and its validated declarations. */
export interface PluginSource {
  readonly source: string;
  readonly manifest: PluginManifest;
}

/** Read-only portion of the native picker API, including Chromium's permission methods. */
export interface PluginFileHandle extends FileSystemFileHandle {
  queryPermission?(descriptor: { mode: 'read' }): Promise<PermissionState>;
  requestPermission?(descriptor: { mode: 'read' }): Promise<PermissionState>;
}

/** Installed sources have a storage key and may remember the file they came from. */
export interface InstalledPluginRecord extends PluginSource {
  readonly id: string;
  readonly installedAt: number;
  readonly fileHandle?: PluginFileHandle;
}
