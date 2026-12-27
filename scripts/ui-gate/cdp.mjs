// Minimal Chrome DevTools Protocol driver for the UI gate: chrome-launcher
// starts headless Chrome, `ws` speaks CDP with flattened sessions. No extra
// browser-automation dependency.
import { launch } from 'chrome-launcher';
import WebSocket from 'ws';

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message}${msg.error.data ? ': ' + msg.error.data : ''}`));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

export async function withChrome(fn) {
  const chrome = await launch({
    chromeFlags: [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--force-device-scale-factor=1',
      '--window-size=1440,900',
    ],
  });
  try {
    const version = await (await fetch(`http://127.0.0.1:${chrome.port}/json/version`)).json();
    const ws = new WebSocket(version.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    const cdp = new Cdp(ws);
    try {
      return await fn(cdp);
    } finally {
      cdp.close();
    }
  } finally {
    try {
      await chrome.kill();
    } catch {
      /* ignore */
    }
  }
}

export async function newPage(cdp) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params = {}) => cdp.send(method, params, sessionId);
  await send('Page.enable');
  await send('Runtime.enable');
  const page = {
    async setViewport(width, height) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    },
    async eval(expression, { awaitPromise = false } = {}) {
      const result = await send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise,
        userGesture: true,
      });
      if (result.exceptionDetails) {
        const details = result.exceptionDetails;
        throw new Error(`page eval failed: ${details.text} ${details.exception?.description ?? ''}`);
      }
      return result.result?.value;
    },
    async goto(url, { waitFor = 'window.__gateReady === true', timeoutMs = 30000 } = {}) {
      await send('Page.navigate', { url });
      const started = Date.now();
      for (;;) {
        const ready = await page.eval(
          `document.readyState === 'complete' && (${waitFor})`,
        );
        if (ready) return;
        if (Date.now() - started > timeoutMs) throw new Error(`page did not become ready in ${timeoutMs}ms: ${url}`);
        await new Promise((r) => setTimeout(r, 50));
      }
    },
    async screenshot({ fullPage = true } = {}) {
      let clip;
      if (fullPage) {
        const metrics = await page.eval(`(() => {
          const doc = document.documentElement;
          const body = document.body;
          const item = document.getElementById('item');
          return {
            width: window.innerWidth,
            height: Math.max(1, Math.ceil(item ? item.getBoundingClientRect().height : doc.scrollHeight)),
          };
        })()`);
        clip = { x: 0, y: 0, width: metrics.width, height: metrics.height, scale: 1 };
      }
      const result = await send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
        ...(clip ? { clip } : {}),
      });
      return Buffer.from(result.data, 'base64');
    },
    async close() {
      try {
        await cdp.send('Target.closeTarget', { targetId });
      } catch {
        /* ignore */
      }
    },
  };
  return page;
}
