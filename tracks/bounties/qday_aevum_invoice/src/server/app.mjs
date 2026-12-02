import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { env } from 'node:process';
import { pathToFileURL } from 'node:url';
import { CHAIN_ID, JsonRpcAevumTransport, SimulatedAevumLedger, TOKEN } from '../chain/aevumAdapter.mjs';
import { InvoiceEngine, InvoiceError } from '../core/invoiceEngine.mjs';

const html = readFileSync(new URL('../../public/index.html', import.meta.url), 'utf8').replace(/\r\n?/g, '\n');
const page = Buffer.from(html);
const inlineHash = tag => {
  const [, content] = html.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return `'sha256-${createHash('sha256').update(content).digest('base64')}'`;
};
const PAGE_CSP = `default-src 'none'; script-src ${inlineHash('script')}; style-src ${inlineHash('style')}; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`;
const BODY_LIMIT = 16_384;
const MERCHANT = Object.freeze({
  name: 'Northstar Studio',
  address: '0x2000000000000000000000000000000000000002',
  aliases: Object.freeze(['Northstar Design']),
});
const PAYER = '0x1000000000000000000000000000000000000001';

function sendJson(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

async function readJson(request) {
  if (Number(request.headers['content-length']) > BODY_LIMIT) {
    throw new InvoiceError(413, 'BODY_TOO_LARGE', 'The JSON body exceeds 16 KiB.');
  }
  const mediaType = request.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    throw new InvoiceError(400, 'EXPECTED_JSON', 'Send an application/json request body.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw new InvoiceError(413, 'BODY_TOO_LARGE', 'The JSON body exceeds 16 KiB.');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {
    // Malformed JSON and invalid UTF-8 share the same client error.
  }
  throw new InvoiceError(400, 'INVALID_JSON', 'Send a valid UTF-8 JSON object.');
}

function takePaymentKey(request, bodyKey) {
  const headers = request.headersDistinct['idempotency-key'] ?? [];
  if (headers.length > 1 || (headers.length === 1 && bodyKey !== undefined && bodyKey !== headers[0])) {
    throw new InvoiceError(400, 'AMBIGUOUS_IDEMPOTENCY_KEY', 'Supply one payment key, or identical values in the header and body.');
  }
  return headers[0] ?? bodyKey;
}

export function createApp({ rpcUrl, explorerUrl } = {}) {
  const ledger = new SimulatedAevumLedger({ balances: { [PAYER]: 2_500_000_000n } });
  const engine = new InvoiceEngine({ ledger, merchants: [MERCHANT] });
  const transport = new JsonRpcAevumTransport({ rpcUrl, explorerUrl });

  return createServer({ requestTimeout: 15_000 }, async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      const path = new URL(request.url, 'http://localhost').pathname;
      const { method } = request;
      if ((path === '/' || path === '/index.html') && (method === 'GET' || method === 'HEAD')) {
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': page.length,
          'Content-Security-Policy': PAGE_CSP,
        });
        return response.end(method === 'HEAD' ? undefined : page);
      }
      if (method === 'GET' && path === '/health') return sendJson(response, 200, { status: 'ok', mode: 'simulation' });
      if (method === 'GET' && path === '/api/config') {
        const account = address => ({ address, balanceMicroUsd8: ledger.getBalance(address).toString() });
        return sendJson(response, 200, {
          mode: 'simulation', chainId: CHAIN_ID, token: TOKEN, addChainRequest: transport.buildAddChainRequest(),
          merchant: MERCHANT, accounts: { payer: account(PAYER), payee: account(MERCHANT.address) },
        });
      }
      if (path === '/api/invoices') {
        if (method === 'GET') return sendJson(response, 200, { invoices: engine.listInvoices() });
        if (method === 'POST') return sendJson(response, 201, { invoice: engine.createInvoice(await readJson(request)) });
      }

      const route = /^\/api\/invoices\/([^/]+)(?:\/(verify-payee|pay|cancel))?$/.exec(path);
      if (route) {
        const [, invoiceId, action] = route;
        if (method === 'GET' && !action) return sendJson(response, 200, { invoice: engine.getInvoice(invoiceId) });
        if (method === 'POST' && action) {
          const body = await readJson(request);
          if (action === 'verify-payee') return sendJson(response, 200, await engine.verifyPayee(invoiceId, body));
          if (action === 'pay') {
            const { idempotencyKey, ...payment } = body;
            const key = takePaymentKey(request, idempotencyKey);
            return sendJson(response, 200, await engine.payInvoice(invoiceId, key, payment));
          }
          if (Object.keys(body).length) throw new InvoiceError(400, 'INVALID_PAYLOAD', 'Cancel expects an empty JSON object.');
          return sendJson(response, 200, { invoice: await engine.cancelInvoice(invoiceId) });
        }
      }
      throw new InvoiceError(404, 'NOT_FOUND', 'Route not found.');
    } catch (error) {
      request.resume();
      if (response.destroyed) return;
      if (error instanceof InvoiceError) return sendJson(response, error.status, { error: error.code, message: error.message });
      return sendJson(response, 500, { error: 'INTERNAL_ERROR', message: 'The server could not complete the request.' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(env.PORT ?? 3000);
  const host = env.HOST ?? '127.0.0.1';
  createApp({ rpcUrl: env.AEVUM_RPC_URL, explorerUrl: env.AEVUM_EXPLORER_URL }).listen(port, host, () => {
    console.log(`Aevum Invoice Vault running in simulation on ${host}:${port}`);
  });
}
