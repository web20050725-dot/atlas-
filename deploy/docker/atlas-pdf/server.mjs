import http from 'node:http';
import process from 'node:process';
import puppeteer from 'puppeteer-core';

const PORT = Number(process.env.PORT || 8080);
const CHROME_BIN = process.env.CHROME_BIN || '/usr/bin/chromium';
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const RENDER_TIMEOUT_MS = 20_000;

const PAPER_SIZES = new Set(['A3', 'A4', 'A5', 'Letter', 'Legal']);
let browserPromise = null;

function getBrowser() {
  if (!browserPromise) {
    browserPromise = puppeteer
      .launch({
        executablePath: CHROME_BIN,
        headless: true,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-gpu',
          '--font-render-hinting=none',
          '--hide-scrollbars',
        ],
      })
      .then((browser) => {
        browser.on('disconnected', () => {
          browserPromise = null;
        });
        return browser;
      })
      .catch((error) => {
        browserPromise = null;
        throw error;
      });
  }
  return browserPromise;
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求体超过 8 MB'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function normalizeInput(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  if (typeof input.html !== 'string' || input.html.length === 0) {
    throw new Error('html 必须是非空字符串');
  }
  const paper = PAPER_SIZES.has(input.paper) ? input.paper : 'A4';
  const orientation = input.orientation === 'landscape' ? 'landscape' : 'portrait';
  const margins = input.marginsMm && typeof input.marginsMm === 'object' ? input.marginsMm : {};
  const margin = {};
  for (const side of ['top', 'right', 'bottom', 'left']) {
    const value = Number(margins[side]);
    margin[side] = `${Number.isFinite(value) ? Math.min(Math.max(value, 0), 50) : 12}mm`;
  }
  const watermark =
    typeof input.watermark === 'string' && input.watermark.trim()
      ? input.watermark.trim().slice(0, 200)
      : null;
  return { html: input.html, paper, orientation, margin, watermark };
}

async function renderPdf(input) {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const url = request.url();
      if (url.startsWith('data:') || url.startsWith('about:') || url.startsWith('blob:')) {
        request.continue();
      } else {
        request.abort();
      }
    });
    await page.setContent(input.html, {
      waitUntil: 'domcontentloaded',
      timeout: RENDER_TIMEOUT_MS,
    });
    if (input.watermark) {
      await page.evaluate((text) => {
        const layer = document.createElement('div');
        layer.setAttribute('data-atlas-watermark', '1');
        layer.textContent = text;
        Object.assign(layer.style, {
          position: 'fixed',
          inset: '0',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          transform: 'rotate(-30deg)',
          fontSize: '42px',
          color: 'rgba(120, 120, 120, 0.16)',
          pointerEvents: 'none',
          zIndex: '2147483647',
          whiteSpace: 'nowrap',
        });
        document.body.appendChild(layer);
      }, input.watermark);
    }
    const pdf = await page.pdf({
      format: input.paper,
      landscape: input.orientation === 'landscape',
      margin: input.margin,
      printBackground: true,
      preferCSSPageSize: false,
      timeout: RENDER_TIMEOUT_MS,
    });
    return Buffer.from(pdf);
  } finally {
    await page.close().catch(() => undefined);
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/healthz') {
      json(res, 200, { status: 'ok' });
      return;
    }
    if (req.method !== 'POST' || req.url !== '/render') {
      json(res, 404, { error: 'not_found' });
      return;
    }
    if (!String(req.headers['content-type'] || '').includes('application/json')) {
      json(res, 415, { error: 'content_type_must_be_json' });
      return;
    }
    const body = await readBody(req);
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      json(res, 400, { error: 'invalid_json' });
      return;
    }
    const input = normalizeInput(parsed);
    const pdf = await renderPdf(input);
    res.writeHead(200, {
      'content-type': 'application/pdf',
      'content-length': pdf.length,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(pdf);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'render_failed';
    json(res, 500, { error: 'render_failed', message: message.slice(0, 300) });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  process.stdout.write(`[atlas-pdf] listening on ${PORT}\n`);
});

async function shutdown() {
  server.close();
  if (browserPromise) {
    const browser = await browserPromise.catch(() => null);
    await browser?.close().catch(() => undefined);
  }
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
