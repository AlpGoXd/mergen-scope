# Device plugin reference for AI assistants

## For people

Give this file to your AI assistant with what your instrument does and how it talks; USB serial is not available yet, so use a local bridge program or a simulated device.
Ask the assistant to save its answer as `<name>.plugin.js`.
Install it in **App settings → Plugins → Install from file…** and use **Reload** while you change it.
Paste this raw link into a chat: https://raw.githubusercontent.com/AlpGoXd/mergen-scope/main/docs/guide/plugin-reference-for-ai.md

## Instructions for the AI

Produce one classic `.js` plugin file. For a physical instrument, also produce one small companion bridge program if needed. Do not use `import` or `export`; call global `definePlugin(definition)` exactly once, synchronously, and set `apiVersion: 1`. The plugin has no direct network, DOM, page, storage, or file access; use only the host-given link (`ctx.link`). WebSocket transport is limited to the host-selected loopback address and port. Never try to bypass these boundaries.

If the user has not supplied them, ask for: transport (simulated or local bridge), bridge port, frequency range, point count, measured S-parameters, and the instrument's commands/protocol. Do not invent undocumented commands or pretend a bridge controls hardware without implementing that protocol.

## How it works

1. The host runs external plugin code in an isolated worker.
2. The host draws the panel from the plugin's declarative schema; plugin code does not draw UI.
3. The host opens the selected transport and calls `connect(ctx)`.
4. The returned session's `identify()` confirms the instrument and provides its identity.
5. The host validates panel settings, then calls `check(settings)` when settings change.
6. **Read** calls `read(settings)` once; **Continuous** calls it repeatedly.
7. `action(id, settings)` handles panel action buttons. The host calls it only while nothing else runs and only with settings that passed validation and `check`. `close()` releases resources.
8. The plugin returns network readings; the host validates and displays them. Each reading's `meta` replaces the live file's metadata.
9. `ctx.setReadouts?.({ id: value })` shows values in the panel's `readout` fields at any time (temperature, battery, calibration status). Readouts are never settings.

Implemented field kinds: `number`, `frequency`, `choice`, `boolean`, `readout`, `action`. Do not use `text`, `section` or `shownWhen`: they are planned and the installer refuses them.

## Contract types

These public declarations are copied from `src/types/plugin.ts`. `serial` transport and `SerialLink` are declared in the contract but are not available to external plugins yet.

```ts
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
```

## Limits

| Area | Limit or rule |
| --- | --- |
| Plugin source | 1 MiB per installed plugin; 20 installed plugins. Bundled source total: 20 MiB. |
| Plugin declaration | 1–8 devices. Only `devices` contribution is supported. |
| IDs | Plugin and device IDs: `/^[a-z0-9][a-z0-9-]{0,63}$/`; device IDs must be unique in the plugin. Field IDs: `/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/`; `__proto__`, `constructor`, `prototype`, and `_form` are reserved. |
| Text | Plugin/device name 1–60 chars; author 1–80; description 1–200; version `x.y.z` (digits only, at most 64 chars); device note at most 80. Panel title 1–60, help at most 200, number/readout unit at most 40; choice option 1–120. Required text is nonblank. |
| Panels | At most 40 fields. Choice has 1–100 distinct options and its default must be one of them. Numeric values must be finite; min/max must contain the default; step must be positive (accepted, not used yet); frequency default/min cannot be negative; integer default must be an integer. |
| Readouts | `ctx.setReadouts?.(values)`: at most 40 keys per call, each a `readout` field of the active panel; values are text up to 120 characters, finite numbers, `true`/`false`, or `null` to clear. Invalid updates are ignored with a device-log line. Cleared on disconnect. |
| Actions | Run only when the device is idle and only with validated, checked visible settings; same deadline as `read`. Without `session.action`, action buttons stay disabled. |
| Transport | `none` or `websocket`. WebSocket port is an integer from 1024 through 65535. External `serial` is rejected as unsupported. |
| Deadlines | Manifest evaluation: 5 s. `connect()`: 30 s. `identify()`: 30 s. `check()`: 2 s. `read()`: `readTimeoutMs`, default 30 s, allowed 1,000–600,000 ms. `action()`: same configured read timeout. `close()`: 1 s. WebSocket link connect: 5 s. WebSocket `receive()`: default 30 s, caller may set timeout. |
| WebSocket | JSON text messages, at most 16 MiB (UTF-8) each; at most 100 unreceived messages and 64 MiB of them together; at most 16 MiB of outgoing data the bridge has not read. Host connects only to `ws://127.0.0.1:<port>/`. |
| Identity | `model` 1–120 characters; optional `firmware` and `serialNumber` up to 120. |
| Reading | `kind: 'network'`; name is nonblank and at most 120 chars; ports integer 1–4; `z0` positive finite; frequencies 2–20,001 finite, non-negative and strictly increasing. |
| S-parameters | At least one key; keys must be `S11` through `S44` and both indices must not exceed `ports`. Each `re` and `im` is a finite-number array exactly as long as `freqHz`. |
| Metadata | Optional plain object with at most 50 entries; keys 1–120 characters; each value a string up to 500 characters or a finite number. |
| Traffic | At most 2,000 messages per second from the plugin to the host; exceeding this ends the plugin. At most 16 pending link requests and 128 pending host calls. |

## Templates

### Simulated device

Save this complete text as `simulated.plugin.js`. It uses a cross-field check, panel controls, a readout, an action, and a deterministic reading.

```js
definePlugin({
  id: 'example-simulated', name: 'Example simulated instrument', version: '1.0.0',
  apiVersion: 1, author: 'Example', description: 'A synthetic one-port sweep.',
  contributes: { devices: [{
    id: 'sim-sweep', name: 'Simulated sweep', transport: { kind: 'none' },
    panel: {
      start: { kind: 'frequency', title: 'Start', defaultValue: 100e6, min: 0 },
      stop: { kind: 'frequency', title: 'Stop', defaultValue: 200e6, min: 0 },
      points: { kind: 'number', title: 'Points', defaultValue: 101, min: 2, max: 20001, integer: true },
      parameter: { kind: 'choice', title: 'Parameter', defaultValue: 'S11', options: ['S11', 'S21'] },
      reset: { kind: 'action', title: 'Reset counter' },
      sweeps: { kind: 'readout', title: 'Sweeps' },
    },
    async connect(ctx) {
      let sweeps = 0;
      // Optional call: hosts before readouts ignore it.
      const publish = () => ctx.setReadouts?.({ sweeps });
      return {
        async identify() {
          publish();
          return { model: 'Synthetic instrument' };
        },
        async action(id) {
          if (id === 'reset') sweeps = 0;
          publish();
        },
        check(settings) {
          return settings.stop > settings.start ? null : 'Stop must be above Start.';
        },
        async read(settings) {
          const count = Math.max(2, Math.min(settings.points, 20001));
          const freqHz = Array.from({ length: count }, (_, i) =>
            settings.start + (settings.stop - settings.start) * i / (count - 1));
          const value = settings.parameter === 'S11' ? 0.2 : 0.8;
          sweeps += 1;
          publish();
          return { kind: 'network', network: {
            name: 'Synthetic sweep', ports: 2, z0: 50, freqHz,
            s: { [settings.parameter]: { re: freqHz.map(() => value), im: freqHz.map(() => 0) } },
          } };
        },
        async close() {},
      };
    },
  }] },
});
```

### WebSocket device and Python bridge

The example uses one JSON request and one JSON response per operation. The bridge below is a protocol skeleton: replace the marked measurement function with commands validated for your instrument. Install Python package `websockets` version 14.0 or newer with `python -m pip install "websockets>=14.0"`.

Origins identify the page that opened the socket. Allow `https://mergenscope.com`, `http://localhost:5173` for development, and optionally `null` when opening `app.html` from disk. `null` is an opaque origin and does not prove the page is Mergen Scope; do not allow it for a bridge that needs authentication or sensitive control.

```js
definePlugin({
  id: 'example-bridge', name: 'Example bridge device', version: '1.0.0',
  apiVersion: 1, author: 'Example', description: 'A local JSON bridge device.',
  contributes: { devices: [{
    id: 'bridge-vna', name: 'Bridge VNA', transport: { kind: 'websocket', defaultPort: 8765 },
    panel: { points: { kind: 'number', title: 'Points', defaultValue: 101, min: 2, max: 20001, integer: true } },
    async connect(ctx) {
      async function request(op, extra = {}) {
        await ctx.link.send({ op, ...extra });
        const reply = await ctx.link.receive({ timeoutMs: 10000 });
        if (!reply || reply.op !== op || reply.ok !== true) {
          throw new Error(reply && reply.error ? reply.error : `Bridge ${op} failed.`);
        }
        return reply;
      }
      return {
        async identify() {
          const r = await request('identify');
          return { model: String(r.model || 'Bridge instrument') };
        },
        async read(settings) {
          const r = await request('read', { points: settings.points });
          if (!Array.isArray(r.freqHz) || !Array.isArray(r.re) || !Array.isArray(r.im)
            || r.freqHz.length !== settings.points || r.re.length !== settings.points || r.im.length !== settings.points) {
            throw new Error('Bridge returned arrays with the wrong length.');
          }
          return { kind: 'network', network: {
            name: 'Bridge sweep', ports: 1, z0: 50, freqHz: r.freqHz,
            s: { S11: { re: r.re, im: r.im } },
          } };
        },
        async close() { await request('close'); },
      };
    },
  }] },
});
```

```python
import asyncio
import json
from websockets.asyncio.server import serve

ALLOWED_ORIGINS = {
    'https://mergenscope.com',
    'http://localhost:5173',
    # 'null',  # Only if you accept that any file page can attempt this connection.
}

async def handle(websocket):
    async for raw in websocket:
        request = None
        try:
            request = json.loads(raw)
            op = request.get('op')
            if op == 'identify':
                response = {'op': op, 'ok': True, 'model': 'Replace with instrument identity'}
            elif op == 'read':
                points = request.get('points')
                if not isinstance(points, int) or not 2 <= points <= 20001:
                    raise ValueError('points must be from 2 to 20001')
                # Replace with bounded instrument commands and measured values.
                freq = [1e6 + i * 1e6 / (points - 1) for i in range(points)]
                response = {'op': op, 'ok': True, 'freqHz': freq,
                            're': [0.1] * points, 'im': [0.0] * points}
            elif op == 'close':
                response = {'op': op, 'ok': True}
            else:
                raise ValueError('unsupported operation')
        except (ValueError, TypeError, json.JSONDecodeError) as error:
            response = {'op': request.get('op') if isinstance(request, dict) else None,
                        'ok': False, 'error': str(error)[:200]}
        await websocket.send(json.dumps(response, allow_nan=False))

async def main():
    async with serve(handle, '127.0.0.1', 8765, origins=list(ALLOWED_ORIGINS), max_size=16 * 1024 * 1024):
        await asyncio.Future()

asyncio.run(main())
```

The WebSocket server binds only to loopback and rejects handshakes whose `Origin` is not allowlisted. Validate command names, types, numeric bounds, response lengths, and instrument data; do not expose arbitrary shell or raw command execution.

## Errors you may see

| Error text | Fix |
| --- | --- |
| `Plugin must call definePlugin exactly once, synchronously.` | Call the global once at file top level; do not wrap it in a timer, promise, or callback. |
| `This plugin needs a newer Mergen Scope.` | Use `apiVersion: 1` for this host. |
| `Device "<id>": USB serial devices are not supported yet.` | Use `none` for simulation or a WebSocket bridge. |
| `Device "<id>": WebSocket port must be an integer from 1024 to 65535.` | Choose a valid local bridge port. |
| `Device "<id>": Invalid device panel field "<field>": <reason>` | Fix that field; the reason names the rule, for example an unsupported kind or a default outside min/max. |
| `Ignored readout update: …` (device log) | Send only `readout` fields of the panel, with text up to 120 characters, finite numbers, booleans or `null`. |
| `More than 64 MiB of WebSocket messages were waiting. The plugin is not reading replies.` | Receive every reply the bridge sends; do not let the bridge push unsolicited data. |
| `Device action "<title>" timed out after <ms> ms.` | Finish the action within `readTimeoutMs`, or raise it. |
| `Plugin returned an invalid identify result.` | Return an object with a non-empty `model` string; optional identity fields must be strings. |
| `Nothing answered on 127.0.0.1:<port>. Start the program this plugin talks to, then connect again.` | Start the local program before connecting and check the configured port and Origin allowlist; this also covers the 5 s connection timeout. |
| `The connection to 127.0.0.1:<port> was lost.` | Restart the local program and connect again; investigate why it closed the socket. |
| `The WebSocket sent invalid JSON.` | Fix the bridge to send one valid JSON value per response. |
| `Plugin <operation> timed out after <ms> ms.` | Keep the operation within its host deadline; shorten work or return control promptly. |
| `Device settings check timed out after 2000 ms.` | Make `check(settings)` finish within two seconds; keep it local and inexpensive. |
| `Device read timed out after <ms> ms.` | Shorten the sweep or set an appropriate `readTimeoutMs` within 1,000–600,000 ms. |
| `Port count must be an integer from 1 to 4.` | Set `network.ports` to the actual integer port count and use only those port indices. |
| `S-parameter key '<key>' is not valid for a <n>-port network.` | Use a key such as `S11` whose row and column are within the declared port count. |
| `Plugin sent more than 2000 messages in one second.` | Reduce logging and link traffic; send only needed messages. |
| `Device reading must be an object.` / `Reading kind must be 'network'.` | Return the required reading envelope. |
| `Frequencies must be finite, non-negative, and strictly increasing.` | Return actual measured finite Hz values in strictly increasing order. |
| `Network reading must include at least one S-parameter entry.` | Include at least one measured valid key such as `S11`. |
| `S-parameter '<key>' must have 're' and 'im' arrays matching freqHz length (<n>).` | Return equal-length real and imaginary arrays for every sample. |
| `Network name must be a non-empty string of at most 120 characters.` | Give the reading a concise nonblank name. |

## Checklist for the AI

- [ ] One classic JavaScript file, no module syntax, one synchronous `definePlugin` call, `apiVersion: 1`.
- [ ] Asked for missing transport, port, frequency range, points, S-parameters, and commands rather than guessing.
- [ ] Stable lowercase IDs, bounded panel fields, and validated bridge replies.
- [ ] Only implemented field kinds; readouts published with `ctx.setReadouts?.(…)`; every `action` field handled by `session.action`.
- [ ] Correct measured frequencies, port count, positive `z0`, and finite S-parameter arrays of matching lengths.
- [ ] WebSocket bridge binds to `127.0.0.1`, uses a strict Origin allowlist, and does not expose arbitrary commands.
- [ ] Included a companion bridge program only when the instrument needs one; its protocol matches the plugin.
- [ ] Described assumptions and how to start the bridge.

## Test and ship

Install the `.plugin.js` file through **App settings → Plugins → Install from file…**. Click **Connect**, then **Read**; verify data and identity. Try **Continuous**, stop it, edit the file, then click **Reload** and reconnect. To include a plugin in a built app copy, run `npm run build` and then `npm run bundle:plugins -- dist/app.html output.html plugin.js`.
