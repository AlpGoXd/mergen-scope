import { createServer } from 'node:http';
import type { RequestListener } from 'node:http';
import { createHash } from 'node:crypto';

/** Each fixture owns its port and closes both HTTP and upgraded connections. */
export async function listenOnLoopback(
  handler: RequestListener = (_request, response) => { response.writeHead(404).end(); },
  configure?: (server: ReturnType<typeof createServer>) => void,
) {
  const server = createServer(handler);
  const sockets = new Set<import('node:net').Socket>();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  configure?.(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a loopback TCP address.');
  return {
    port: address.port,
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      for (const socket of sockets) socket.destroy();
    }),
  };
}

interface WebSocketPeer {
  reply(message: unknown): void;
  replyBinary(bytes: Uint8Array): void;
}

interface WebSocketFixture {
  request?: RequestListener;
  onUpgrade?(path: string | undefined): void;
  onText?(text: string, peer: WebSocketPeer): void;
  onBinary?(bytes: Uint8Array, peer: WebSocketPeer): void;
}

function frame(opcode: number, payload: Buffer): Buffer {
  if (payload.length > 0xffff) throw new Error('Test WebSocket frame exceeds 65535 bytes.');
  const header = Buffer.alloc(payload.length < 126 ? 2 : 4);
  header[0] = 0x80 | opcode;
  header[1] = payload.length < 126 ? payload.length : 126;
  if (header.length === 4) header.writeUInt16BE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

/** Chromium sends short, unfragmented masked frames for these fixtures. */
export async function startLoopbackWebSocket(fixture: WebSocketFixture) {
  let connections = 0;
  const errors: Error[] = [];
  const listener = await listenOnLoopback(fixture.request, server => {
    server.on('upgrade', (request, socket, head) => {
      const key = request.headers['sec-websocket-key'];
      if (typeof key !== 'string') {
        socket.destroy();
        return;
      }
      fixture.onUpgrade?.(request.url);
      connections += 1;
      socket.once('close', () => { connections -= 1; });
      socket.on('error', error => errors.push(error));
      const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      socket.write([
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '', '',
      ].join('\r\n'));

      const peer: WebSocketPeer = {
        reply: message => socket.write(frame(1, Buffer.from(JSON.stringify(message)))),
        replyBinary: bytes => socket.write(frame(2, Buffer.from(bytes))),
      };
      let pending = Buffer.alloc(0);
      const receive = (chunk: Buffer) => {
        pending = Buffer.concat([pending, chunk]);
        try {
          while (pending.length >= 2) {
            const flags = pending.readUInt8(0);
            const size = pending.readUInt8(1);
            const opcode = flags & 0x0f;
            const lengthCode = size & 0x7f;
            if ((flags & 0xf0) !== 0x80 || (size & 0x80) === 0 || lengthCode === 127) {
              throw new Error('Unsupported test WebSocket frame.');
            }
            const maskOffset = lengthCode === 126 ? 4 : 2;
            if (pending.length < maskOffset) return;
            const length = lengthCode === 126 ? pending.readUInt16BE(2) : lengthCode;
            const start = maskOffset + 4;
            if (pending.length < start + length) return;
            const payload = pending.subarray(start, start + length);
            for (let i = 0; i < length; i += 1) {
              payload.writeUInt8(payload.readUInt8(i) ^ pending.readUInt8(maskOffset + i % 4), i);
            }
            pending = pending.subarray(start + length);
            if (opcode === 8) {
              socket.end(frame(8, payload));
              return;
            }
            if (opcode === 9) socket.write(frame(10, payload));
            else if (opcode === 1) fixture.onText?.(payload.toString('utf8'), peer);
            else if (opcode === 2 && fixture.onBinary) fixture.onBinary(payload, peer);
            else if (opcode !== 10) throw new Error(`Unexpected test WebSocket opcode ${opcode}.`);
          }
        } catch (error) {
          errors.push(error instanceof Error ? error : new Error(String(error)));
          socket.destroy();
        }
      };
      socket.on('data', receive);
      receive(head);
    });
  });
  return {
    ...listener,
    url: listener.origin.replace('http:', 'ws:'),
    connectionCount: () => connections,
    errors,
  };
}
