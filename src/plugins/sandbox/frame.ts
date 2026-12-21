import { errorText } from './protocol';
import { MAX_MESSAGES_PER_SECOND, MESSAGE_RATE_ERROR, createSandboxPeer, makeMessageRateLimit } from './peer';
import { makeWorkerSource } from './worker-bootstrap';
import type { MessageLink } from '../../types/plugin';

const FRAME_POLICY = "default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:";

// Serialized as inline script in the opaque frame. Never interpolate plugin source into HTML.
function frameInitializer(withinRateLimit: () => boolean): void {
  addEventListener('message', (event: MessageEvent<unknown>) => {
    if (event.source !== parent || typeof event.data !== 'string' || event.ports.length !== 1) return;
    const port = event.ports[0];
    if (!port) return;
    try {
      const url = URL.createObjectURL(new Blob([event.data], { type: 'text/javascript' }));
      try {
        const worker = new Worker(url);
        worker.addEventListener('error', (error) => {
          parent.postMessage({ type: 'worker-error', text: error.message?.slice(0, 300) }, '*');
        });
        // Report only that an event arrived. Worker payloads stay in the opaque frame.
        let rateLimited = false;
        const recordDefaultEvent = () => {
          if (rateLimited) return;
          if (withinRateLimit()) {
            parent.postMessage({ type: 'worker-default-event' }, '*');
            return;
          }
          rateLimited = true;
          worker.terminate();
          parent.postMessage({ type: 'worker-message-limit' }, '*');
        };
        worker.addEventListener('message', recordDefaultEvent);
        worker.addEventListener('messageerror', recordDefaultEvent);
        worker.postMessage('mergen-port', [port]);
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch {
      parent.postMessage({ type: 'worker-error', text: 'Could not start the plugin worker.' }, '*');
    }
  }, { once: true });
  parent.postMessage({ type: 'frame-ready' }, '*');
}

export function openSandbox(source: string, options: {
  readonly link: MessageLink | null;
  readonly log: (message: string) => void;
  readonly onFailure: (reason: string) => void;
  readonly onReadouts?: (values: Readonly<Record<string, string | number | boolean | null>>) => void;
}) {
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.setAttribute('sandbox', 'allow-scripts');
  const rateLimit = `(${makeMessageRateLimit.toString()})(${MAX_MESSAGES_PER_SECOND})`;
  frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${FRAME_POLICY}"><script>(${frameInitializer.toString()})(${rateLimit});</script>`;
  const channel = new MessageChannel();
  let transferred = false;
  const peer = createSandboxPeer(channel.port1, {
    ...options,
    remove() {
      window.removeEventListener('message', onFrameMessage);
      window.removeEventListener('pagehide', onPageHide);
      if (!transferred) channel.port2.close();
      frame.remove();
    },
  });

  function onFrameMessage(event: MessageEvent<unknown>): void {
    if (event.source !== frame.contentWindow || event.origin !== 'null'
      || typeof event.data !== 'object' || event.data === null) return;
    const message = event.data as { readonly type?: unknown; readonly text?: unknown };
    if (message.type === 'frame-ready' && !transferred && frame.contentWindow) {
      try {
        frame.contentWindow.postMessage(makeWorkerSource(source), '*', [channel.port2]);
        transferred = true;
      } catch (error) {
        peer.fail(errorText(error, 'Could not start the plugin sandbox.'));
      }
    } else if (message.type === 'worker-default-event' && transferred) {
      peer.recordWorkerMessage();
    } else if (message.type === 'worker-message-limit' && transferred) {
      peer.fail(MESSAGE_RATE_ERROR);
    } else if (message.type === 'worker-error') {
      peer.fail(errorText(message.text, 'Plugin script failed.'));
    }
  }

  function onPageHide(): void {
    peer.fail('Plugin sandbox closed when the page was left.');
  }

  window.addEventListener('message', onFrameMessage);
  window.addEventListener('pagehide', onPageHide);
  try {
    document.body.append(frame);
  } catch (error) {
    peer.dispose();
    throw error;
  }
  return peer;
}
