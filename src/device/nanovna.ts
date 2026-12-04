// USB CDC interface used by the stock NanoVNA-H. Other STM devices can share this ID,
// so the shell must also identify its board before any measurement is accepted.
const usbFilter = { usbVendorId: 0x0483, usbProductId: 0x5740 };
const maxPoints = 4096;
const maxReplyBytes = 256 * 1024;
const commandTimeoutMs = 8000;
const cleanupTimeoutMs = 1500;
const numericField = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

interface NanoPort {
  getInfo(): { usbVendorId?: number; usbProductId?: number };
  open(options: { baudRate: number }): Promise<void>;
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
  close(): Promise<void>;
}
interface BrowserSerial {
  requestPort(options: { filters: typeof usbFilter[] }): Promise<NanoPort>;
}
function serialApi(): BrowserSerial | undefined {
  return typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { serial?: BrowserSerial }).serial;
}

export function canReadNanoVna(): boolean {
  return typeof serialApi()?.requestPort === 'function';
}

function withDeadline<T>(operation: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
  return Promise.race([operation, timeout]).finally(() => clearTimeout(timer));
}

type NanoCommand = 'version' | 'info' | 'frequencies' | 'data 0';
async function commandReply(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  writer: WritableStreamDefaultWriter<Uint8Array>,
  command: NanoCommand,
): Promise<string[]> {
  await writer.write(new TextEncoder().encode(command + '\r'));
  // Commands echo before their response. An initial prompt or stale output from
  // when the port opened cannot satisfy a new command.
  let echoed = false;
  let bytes = 0;
  let partial = '';
  const rows: string[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) throw new Error('The NanoVNA disconnected before the sweep finished. Reconnect it and try again.');
    bytes += chunk.value.byteLength;
    if (bytes > maxReplyBytes) throw new Error('The NanoVNA reply exceeds the supported sweep size. Export a Touchstone file instead.');
    const decoded = decoder.decode(chunk.value, { stream: true });
    if (/[^\t\r\n\x20-\x7e]/.test(decoded)) throw new Error('The port returned non-ASCII data. Select the classic NanoVNA-H USB serial port.');
    const lines = (partial + decoded).split('\n');
    partial = lines.pop() ?? '';
    if (partial.length > 2048) throw new Error('The NanoVNA sent an invalid response line. Reconnect the analyzer.');
    for (const line of lines) {
      const text = line.replace(/\r$/, '');
      if (!echoed) {
        if (text === command || text === 'ch> ' + command) echoed = true;
      } else if (text === 'ch> ') {
        return rows;
      } else if (text.trim()) {
        if (text.length > 2048 || rows.length >= maxPoints) throw new Error('The NanoVNA reply exceeds the supported sweep size. Export a Touchstone file instead.');
        rows.push(text.trim());
      }
    }
    if (echoed && partial === 'ch> ') return rows;
  }
}

function parseAxis(rows: readonly string[]): number[] {
  const axis = rows.map(row => /^\d+$/.test(row) ? Number(row) : NaN);
  if (!axis.length || axis.some((hz, i) => !Number.isSafeInteger(hz) || hz < 0 || (i > 0 && hz <= (axis[i - 1] ?? Infinity)))) {
    throw new Error('The NanoVNA returned an invalid frequency list. Select a frequency span on the analyzer and try again.');
  }
  return axis;
}

function s11File(version: string, axis: readonly number[], data: readonly string[], secondAxis: readonly number[]): File {
  if (axis.length !== secondAxis.length || axis.some((hz, index) => hz !== secondAxis[index])) {
    throw new Error('The NanoVNA frequency span changed during the read. Leave its sweep settings steady and try again.');
  }
  if (data.length !== axis.length) throw new Error('The NanoVNA frequency and S11 point counts differ. Read the sweep again.');
  const lines = [
    '! NanoVNA-H current S11 buffer; firmware ' + version,
    '! Reference: nominal 50 ohms for stock NanoVNA-H firmware.',
    '# Hz S RI R 50',
  ];
  data.forEach((line, index) => {
    const fields = line.split(/\s+/);
    if (fields.length !== 2 || !fields.every(value => numericField.test(value) && Number.isFinite(Number(value)))) {
      throw new Error('The NanoVNA returned invalid S11 values. Check the USB connection and read the sweep again.');
    }
    lines.push(axis[index] + ' ' + fields.join(' '));
  });
  const stamp = new Date().toISOString().replace(/:/g, '-');
  return new File([lines.join('\r\n') + '\r\n'], 'NanoVNA-H-' + stamp + '.s1p', { type: 'text/plain' });
}

/** Call directly from a user gesture. The chooser scopes each read to a user-selected physical device. */
export async function readNanoVnaSweep(): Promise<File> {
  const serial = serialApi();
  if (!serial) throw new Error('Open the app in desktop Chrome or Edge to use USB, or open an exported .s1p file.');
  let port: NanoPort;
  try {
    port = await serial.requestPort({ filters: [usbFilter] });
  } catch (error) {
    if (error instanceof Error && error.name === 'NotFoundError') throw new Error('No NanoVNA was selected. Choose its USB serial port to read a sweep.');
    throw new Error('USB selection is unavailable. Open the app directly in desktop Chrome or Edge and allow serial access.');
  }
  const info = port.getInfo();
  if (info.usbVendorId !== usbFilter.usbVendorId || info.usbProductId !== usbFilter.usbProductId) {
    throw new Error('This USB device does not match the classic NanoVNA-H. Select its USB serial port.');
  }

  let abandoned = false;
  try {
    const opening = port.open({ baudRate: 115200 }).then(async () => { if (abandoned) await port.close(); });
    await withDeadline(opening, commandTimeoutMs, 'Timed out opening the port.');
  } catch {
    abandoned = true;
    throw new Error('Could not open the NanoVNA port. Close other VNA software using it, check USB, and try again.');
  }

  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let writer: WritableStreamDefaultWriter<Uint8Array> | undefined;
  let complete = false;
  try {
    if (!port.readable || !port.writable) throw new Error('The NanoVNA serial streams are unavailable. Reconnect it and try again.');
    reader = port.readable.getReader();
    writer = port.writable.getWriter();
    const input = reader;
    const output = writer;
    const query = (command: NanoCommand) => withDeadline(commandReply(input, output, command), commandTimeoutMs,
      'The NanoVNA timed out answering "' + command + '". Check the USB connection and retry.');
    const versions = await query('version');
    const version = versions[0];
    if (versions.length !== 1 || !version || !/^[vV]?\d+\.\d+(?:\.\d+)?(?:[-+._][A-Za-z0-9.-]+)?$/.test(version)) {
      throw new Error('The device did not return a supported NanoVNA firmware version. Select the classic NanoVNA-H.');
    }
    const board = await query('info');
    if (!board.some(line => /^Board:\s*NanoVNA-H$/i.test(line))) throw new Error('The selected device did not identify as a NanoVNA-H. Open an exported .s1p file for other models.');
    const axis = parseAxis(await query('frequencies'));
    const data = await query('data 0');
    const file = s11File(version, axis, data, parseAxis(await query('frequencies')));
    complete = true;
    return file;
  } catch (error) {
    if (error instanceof Error && error.name === 'Error') throw error;
    throw new Error('The NanoVNA serial read failed. Reconnect the analyzer, close other VNA software, and retry.');
  } finally {
    const cleanup: Promise<unknown>[] = [];
    if (reader) cleanup.push(reader.cancel());
    if (writer && !complete) cleanup.push(writer.abort());
    await withDeadline(Promise.allSettled(cleanup), cleanupTimeoutMs, 'Stream cleanup timed out.').catch(() => undefined);
    reader?.releaseLock();
    writer?.releaseLock();
    try {
      await withDeadline(port.close(), cleanupTimeoutMs, 'Port close timed out.');
    } catch {
      if (complete) throw new Error('The NanoVNA port did not close cleanly. Reconnect the analyzer and retry.');
    }
  }
}
