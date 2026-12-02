import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { request } from 'node:http';
import test from 'node:test';
import { Script } from 'node:vm';
import { CHAIN_ID, JsonRpcAevumTransport, keccak256, LedgerError, MAX_UINT256,
  SimulatedAevumLedger, ZERO_ADDRESS } from '../src/chain/aevumAdapter.mjs';
import { formatUsd8, InvoiceEngine, InvoiceError, parseUsd8 } from '../src/core/invoiceEngine.mjs';
import { createApp } from '../src/server/app.mjs';

const PAYEE = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
const PAYER = '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359';
const OTHER = '0x1000000000000000000000000000000000000001';
const AMOUNT = 125_450_000n;
const INITIAL = 2_500_000_000n;
const MERCHANT = { address: PAYEE, name: 'Northstar Studio', aliases: ['Northstar Design'] };

function fixture({ beforeTransfer, transferTimeoutMs, balance = INITIAL, customLedger } = {}) {
  let time = 1_800_000_000;
  const clock = () => time;
  const ledger = new SimulatedAevumLedger({ beforeTransfer, transferTimeoutMs, clock, balances: { [PAYER]: balance } });
  const engine = new InvoiceEngine({ ledger: customLedger ?? ledger, clock, merchants: [MERCHANT] });
  const create = overrides => engine.createInvoice({ payee: PAYEE, payeeName: MERCHANT.name, payer: PAYER,
    amount: '125.45', ...overrides });
  const verify = (invoice, name = MERCHANT.name) => engine.verifyPayee(invoice.invoiceId, { payeeName: name });
  const pay = (invoice, key = 'payment-1', body = {}) => engine.payInvoice(invoice.invoiceId, key,
    { payer: PAYER, amountMicroUsd8: invoice.amountMicroUsd8, ...body });
  return { ledger, engine, create, verify, pay, advance: seconds => { time += seconds; }, clock };
}

function hasError(status, code) {
  return error => error instanceof InvoiceError && error.status === status && error.code === code;
}

function gate() {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  return { waiting, release };
}

function assertNoPayment({ ledger, engine }, invoice, expectedStatus = 'OPEN', balance = INITIAL) {
  assert.equal(engine.getInvoice(invoice.invoiceId).status, expectedStatus);
  assert.equal(engine.getInvoice(invoice.invoiceId).receipt, null);
  assert.equal(ledger.getBalance(PAYER), balance);
  assert.equal(ledger.getBalance(invoice.payee), 0n);
  assert.equal(ledger.getReceipts().length, 0);
}

test('(e) decimal strings parse to exact six-decimal micro-units', () => {
  assert.equal(parseUsd8('0'), 0n);
  assert.equal(parseUsd8('0.000001'), 1n);
  assert.equal(parseUsd8('000125.45'), AMOUNT);
  assert.equal(parseUsd8(AMOUNT), AMOUNT);
  assert.equal(formatUsd8(0n), '0.000000');
  assert.equal(formatUsd8(AMOUNT), '125.450000');
  assert.equal(formatUsd8('0000001'), '0.000001');
});

test('(e) invalid decimal and micro-unit inputs are rejected without rounding', () => {
  for (const value of [0, 0.1, NaN, Infinity, -1n, '-1', '', '0.0000001', '1e6', '1.', '.1', ' 1', '1\n', '+1', null, {}]) {
    assert.throws(() => parseUsd8(value), TypeError);
  }
  for (const value of [-1n, -1, '1.0', '1e6', '1\n', NaN, Infinity, '']) assert.throws(() => formatUsd8(value), TypeError);
});

test('(e) amounts above MAX_SAFE_INTEGER settle and serialize exactly', async () => {
  const value = '9007199254740993.000001';
  const amount = 9_007_199_254_740_993_000_001n;
  const f = fixture({ balance: amount + 1n });
  assert.equal(parseUsd8(value), amount);
  assert.equal(formatUsd8(amount), value);
  const invoice = f.create({ amount: value });
  await f.verify(invoice);
  const result = await f.pay(invoice);
  assert.equal(JSON.parse(JSON.stringify(result)).receipt.amountMicroUsd8, amount.toString());
  assert.equal(f.ledger.getBalance(PAYER), 1n);
  assert.equal(f.ledger.getBalance(PAYEE), amount);
});

test('creation validates the amount, memo, expiry, fields and addresses', () => {
  const f = fixture();
  for (const amount of ['0', 1, MAX_UINT256 + 1n]) assert.throws(() => f.create({ amount }), hasError(400, 'INVALID_AMOUNT'));
  for (const expiresAt of [-1, '0', f.clock(), Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => f.create({ expiresAt }), hasError(400, 'INVALID_EXPIRY'));
  }
  assert.throws(() => f.create({ memo: 'x'.repeat(241) }), hasError(400, 'INVALID_MEMO'));
  assert.throws(() => f.create({ memo: false }), hasError(400, 'INVALID_MEMO'));
  assert.throws(() => f.create({ extra: true }), hasError(400, 'INVALID_PAYLOAD'));
  assert.throws(() => f.engine.createInvoice([]), hasError(400, 'INVALID_PAYLOAD'));
  assert.throws(() => f.create({ payee: ZERO_ADDRESS }), hasError(400, 'INVALID_ADDRESS'));
  assert.throws(() => f.create({ payer: '123' }), hasError(400, 'INVALID_ADDRESS'));
  assert.deepEqual(f.engine.listInvoices(), []);
});

test('invoices are immutable snapshots and unknown IDs return 404', async () => {
  const f = fixture();
  const invoice = f.create({ payee: PAYEE.toLowerCase(), payer: null, memo: 'Artwork' });
  assert.equal(invoice.payee, PAYEE);
  assert.equal(invoice.payer, null);
  assert.equal(invoice.status, 'OPEN');
  assert.equal(invoice.verification, null);
  assert.equal(f.engine.getInvoice(invoice.invoiceId), invoice);
  assert.deepEqual(f.engine.listInvoices(), [invoice]);
  assert.throws(() => { invoice.status = 'PAID'; }, TypeError);
  assert.throws(() => f.engine.getInvoice('missing'), hasError(404, 'INVOICE_NOT_FOUND'));
  await assert.rejects(f.verify({ invoiceId: 'missing' }), hasError(404, 'INVOICE_NOT_FOUND'));
  await assert.rejects(f.pay({ ...invoice, invoiceId: 'missing' }), hasError(404, 'INVOICE_NOT_FOUND'));
  await assert.rejects(f.engine.cancelInvoice('missing'), hasError(404, 'INVOICE_NOT_FOUND'));
});

test('CoP checks EIP-55 and matches the exact normalized alias', async () => {
  const f = fixture();
  assert.throws(() => f.create({ payee: PAYEE.replace('aA', 'aa') }), hasError(400, 'INVALID_ADDRESS'));
  const invoice = f.create({ payeeName: 'NORTHSTAR DESIGN' });
  assert.deepEqual(await f.verify(invoice, '  Ｎｏｒｔｈｓｔａｒ   Studio  '), { copStatus: 'EXACT_MATCH', riskWarning: null });
});

test('CoP blocks close matches and allows corrected verification', async () => {
  const f = fixture();
  const invoice = f.create();
  const result = await f.verify(invoice, 'Northstar Studios');
  assert.equal(result.copStatus, 'NAME_MISMATCH');
  assert.ok(result.riskWarning);
  await assert.rejects(f.pay(invoice), hasError(422, 'PAYEE_NOT_CONFIRMED'));
  await f.verify(invoice);
  assert.equal((await f.pay(invoice)).idempotentReplay, false);
});

test('CoP uses independent registration and detects an unknown account', async () => {
  const f = fixture();
  const invoice = f.create({ payee: OTHER });
  const result = await f.verify(invoice);
  assert.equal(result.copStatus, 'UNVERIFIED_PAYEE');
  assert.ok(result.riskWarning);
  await assert.rejects(f.pay(invoice), hasError(422, 'PAYEE_NOT_CONFIRMED'));
  assertNoPayment(f, invoice);
});

test('CoP blocks a substituted invoice name even with a registered lookup name', async () => {
  const f = fixture();
  const invoice = f.create({ payeeName: 'Other Vendor' });
  assert.equal((await f.verify(invoice)).copStatus, 'NAME_MISMATCH');
  await assert.rejects(f.pay(invoice), hasError(422, 'PAYEE_NOT_CONFIRMED'));
});

test('CoP rejects invalid names, unexpected verification fields, and duplicate registration', async () => {
  const f = fixture();
  const invoice = f.create();
  assert.throws(() => f.create({ payeeName: ' '.repeat(4) }), hasError(400, 'INVALID_PAYEE_NAME'));
  await assert.rejects(f.verify(invoice, 42), hasError(400, 'INVALID_PAYEE_NAME'));
  await assert.rejects(f.verify(invoice, 'x'.repeat(121)), hasError(400, 'INVALID_PAYEE_NAME'));
  await assert.rejects(f.engine.verifyPayee(invoice.invoiceId, { payeeName: MERCHANT.name, extra: true }), hasError(400, 'INVALID_PAYLOAD'));
  assert.throws(() => new InvoiceEngine({ merchants: [MERCHANT, { ...MERCHANT, address: PAYEE.toLowerCase() }] }), TypeError);
});

test('payment requires explicit CoP and an exact amount', async () => {
  const f = fixture();
  const invoice = f.create();
  await assert.rejects(f.pay(invoice), hasError(422, 'PAYEE_NOT_CONFIRMED'));
  await f.verify(invoice);
  await assert.rejects(f.pay(invoice, 'key', { amountMicroUsd8: '1' }), hasError(422, 'AMOUNT_MISMATCH'));
  assertNoPayment(f, invoice);
});

test('payment rejects invalid keys and invalid or unexpected request fields', async () => {
  const f = fixture();
  const invoice = f.create();
  for (const key of ['', 1, 'has spaces', 'end\n', 'x'.repeat(129)]) {
    await assert.rejects(f.pay(invoice, key), hasError(400, 'INVALID_IDEMPOTENCY_KEY'));
  }
  for (const amountMicroUsd8 of [1, '0', '-1', '1.0', '1e6', MAX_UINT256 + 1n]) {
    await assert.rejects(f.pay(invoice, 'key', { amountMicroUsd8 }), hasError(400, 'INVALID_AMOUNT'));
  }
  await assert.rejects(f.pay(invoice, 'key', { payee: OTHER }), hasError(400, 'INVALID_PAYLOAD'));
  await assert.rejects(f.engine.payInvoice(invoice.invoiceId, 'key', null), hasError(400, 'INVALID_PAYLOAD'));
  assertNoPayment(f, invoice);
});

test('a successful payment changes both balances and emits one immutable receipt', async () => {
  const f = fixture();
  const invoice = f.create({ payer: null });
  await f.verify(invoice);
  const result = await f.pay(invoice);
  assert.equal(result.idempotentReplay, false);
  assert.equal(result.chargedMicroUsd8, String(AMOUNT));
  assert.equal(f.ledger.getBalance(PAYER), INITIAL - AMOUNT);
  assert.equal(f.ledger.getBalance(PAYEE), AMOUNT);
  assert.equal(f.engine.getInvoice(invoice.invoiceId).status, 'PAID');
  assert.equal(f.engine.getInvoice(invoice.invoiceId).receipt, result.receipt);
  assert.deepEqual(f.ledger.getReceipts(), [result.receipt]);
  assert.equal(result.receipt.chainId, CHAIN_ID);
  assert.equal(result.receipt.blockNumber, 1);
  assert.equal(result.receipt.paidAt, f.clock());
  assert.match(result.receipt.txHash, /^0x[0-9a-f]{64}$/);
  assert.match(result.receipt.receiptHash, /^0x[0-9a-f]{64}$/);
  assert.deepEqual(result.receipt.logs, [{ event: 'InvoicePaid', invoiceId: invoice.invoiceId, idempotencyKey: 'payment-1',
    payer: PAYER, payee: PAYEE, amountMicroUsd8: String(AMOUNT), paidAt: f.clock() }]);
  assert.throws(() => result.receipt.logs.pop(), TypeError);
});

test('(a) simultaneous requests with different keys settle the invoice exactly once', async () => {
  let settlements = 0;
  const entered = gate();
  const finish = gate();
  const f = fixture({ beforeTransfer: async () => { settlements++; entered.release(); await finish.waiting; } });
  const invoice = f.create();
  await f.verify(invoice);
  const first = f.pay(invoice, 'first');
  await entered.waiting;
  const requests = Promise.allSettled([first, f.pay(invoice, 'second')]);
  finish.release();
  const [winner, loser] = await requests;
  assert.equal(winner.status, 'fulfilled');
  assert.equal(loser.status, 'rejected');
  assert.ok(hasError(409, 'ALREADY_PAID')(loser.reason));
  assert.equal(settlements, 1);
  assert.equal(INITIAL - f.ledger.getBalance(PAYER), AMOUNT);
  assert.equal(f.ledger.getBalance(PAYEE), AMOUNT);
});

test('(a) a global key serializes parallel requests on different invoices', async () => {
  let settlements = 0;
  const f = fixture({ beforeTransfer: () => { settlements++; } });
  const first = f.create();
  const second = f.create();
  await Promise.all([f.verify(first), f.verify(second)]);
  const [winner, loser] = await Promise.allSettled([f.pay(first), f.pay(second)]);
  assert.equal(winner.status, 'fulfilled');
  assert.ok(hasError(409, 'IDEMPOTENCY_CONFLICT')(loser.reason));
  assert.equal(settlements, 1);
  assert.equal(f.engine.getInvoice(second.invoiceId).status, 'OPEN');
  assert.equal(f.ledger.getBalance(PAYEE), AMOUNT);
});

test('(a) different invoices and keys cannot overspend a shared balance', async () => {
  const f = fixture({ balance: AMOUNT });
  const first = f.create();
  const second = f.create();
  await Promise.all([f.verify(first), f.verify(second)]);
  const results = await Promise.allSettled([f.pay(first, 'first'), f.pay(second, 'second')]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.ok(hasError(422, 'INSUFFICIENT_BALANCE')(results.find(result => result.status === 'rejected').reason));
  assert.equal(f.ledger.getBalance(PAYER), 0n);
  assert.equal(f.ledger.getBalance(PAYEE), AMOUNT);
});

test('(b) a concurrent same-key retry returns the same receipt object and a zero debit', async () => {
  const f = fixture();
  const invoice = f.create();
  await f.verify(invoice);
  const [initial, replay] = await Promise.all([f.pay(invoice), f.pay(invoice)]);
  assert.equal(initial.idempotentReplay, false);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.chargedMicroUsd8, '0');
  assert.equal(replay.receipt, initial.receipt);
  assert.equal(f.ledger.getBalance(PAYER), INITIAL - AMOUNT);
  assert.equal(f.ledger.getReceipts().length, 1);
});

test('(b) normalized payer and amount replay after the invoice expiry', async () => {
  const f = fixture();
  const invoice = f.create({ expiresAt: f.clock() + 1 });
  await f.verify(invoice);
  const initial = await f.pay(invoice);
  f.advance(2);
  const replay = await f.pay(invoice, 'payment-1', { payer: PAYER.toLowerCase(), amountMicroUsd8: AMOUNT });
  assert.deepEqual(replay, { idempotentReplay: true, chargedMicroUsd8: '0', receipt: initial.receipt });
});

test('(c) a successful key with a different payer, amount or invoice returns 409', async () => {
  const f = fixture();
  const invoice = f.create();
  const otherInvoice = f.create();
  await f.verify(invoice);
  const { receipt } = await f.pay(invoice);
  await assert.rejects(f.pay(invoice, 'payment-1', { payer: OTHER }), hasError(409, 'IDEMPOTENCY_CONFLICT'));
  await assert.rejects(f.pay(invoice, 'payment-1', { amountMicroUsd8: '1' }), hasError(409, 'IDEMPOTENCY_CONFLICT'));
  await assert.rejects(f.pay(otherInvoice), hasError(409, 'IDEMPOTENCY_CONFLICT'));
  assert.equal(f.engine.getInvoice(invoice.invoiceId).receipt, receipt);
  assert.equal(f.ledger.getBalance(PAYER), INITIAL - AMOUNT);
  assert.equal(f.ledger.getReceipts().length, 1);
});

test('(c) a fresh key, cancellation and CoP changes cannot overwrite a paid invoice', async () => {
  const f = fixture();
  const invoice = f.create();
  await f.verify(invoice);
  const { receipt } = await f.pay(invoice);
  await assert.rejects(f.pay(invoice, 'new-key'), hasError(409, 'ALREADY_PAID'));
  await assert.rejects(f.engine.cancelInvoice(invoice.invoiceId), hasError(409, 'ALREADY_PAID'));
  await assert.rejects(f.verify(invoice), hasError(409, 'ALREADY_PAID'));
  assert.equal(f.engine.getInvoice(invoice.invoiceId).receipt, receipt);
  assert.equal(f.ledger.getBalance(PAYEE), AMOUNT);
});

test('(d) expired invoices fail at the boundary without spending a key', async () => {
  const f = fixture();
  const invoice = f.create({ expiresAt: f.clock() + 1 });
  await f.verify(invoice);
  f.advance(1);
  await assert.rejects(f.pay(invoice), hasError(422, 'INVOICE_EXPIRED'));
  assertNoPayment(f, invoice);
  const next = f.create();
  await f.verify(next);
  assert.equal((await f.pay(next)).idempotentReplay, false);
});

test('(d) a cancellation queued ahead of payment wins without charging', async () => {
  const f = fixture();
  const invoice = f.create();
  await f.verify(invoice);
  const cancel = f.engine.cancelInvoice(invoice.invoiceId);
  const payment = assert.rejects(f.pay(invoice), hasError(422, 'INVOICE_NOT_OPEN'));
  assert.equal((await cancel).status, 'CANCELLED');
  await payment;
  await assert.rejects(f.engine.cancelInvoice(invoice.invoiceId), hasError(422, 'INVOICE_NOT_OPEN'));
  assertNoPayment(f, invoice, 'CANCELLED');
});

test('(d) a payment already settling wins over a later cancellation', async () => {
  const entered = gate();
  const finish = gate();
  const f = fixture({ beforeTransfer: async () => { entered.release(); await finish.waiting; } });
  const invoice = f.create();
  await f.verify(invoice);
  const payment = f.pay(invoice);
  await entered.waiting;
  const cancel = assert.rejects(f.engine.cancelInvoice(invoice.invoiceId), hasError(409, 'ALREADY_PAID'));
  finish.release();
  await Promise.all([payment, cancel]);
  assert.equal(f.engine.getInvoice(invoice.invoiceId).status, 'PAID');
  assert.equal(f.ledger.getBalance(PAYEE), AMOUNT);
});

test('(d) expiry during an in-flight transfer aborts before ledger mutation', async () => {
  let f;
  f = fixture({ beforeTransfer: () => f.advance(2) });
  const invoice = f.create({ expiresAt: f.clock() + 1 });
  await f.verify(invoice);
  await assert.rejects(f.pay(invoice), hasError(422, 'INVOICE_EXPIRED'));
  assertNoPayment(f, invoice);
});

test('(d) insufficient balance rolls back and the original key succeeds after funding', async () => {
  const f = fixture({ balance: AMOUNT - 1n });
  const invoice = f.create();
  await f.verify(invoice);
  await assert.rejects(f.pay(invoice), hasError(422, 'INSUFFICIENT_BALANCE'));
  assertNoPayment(f, invoice, 'OPEN', AMOUNT - 1n);
  f.ledger.setBalance(PAYER, AMOUNT);
  assert.equal((await f.pay(invoice)).idempotentReplay, false);
  assert.equal(f.ledger.getBalance(PAYER), 0n);
});

test('(d) an incorrect designated payer leaves the key available for the right payer', async () => {
  const f = fixture();
  const invoice = f.create();
  await f.verify(invoice);
  await assert.rejects(f.pay(invoice, 'payment-1', { payer: OTHER }), hasError(422, 'PAYER_MISMATCH'));
  assertNoPayment(f, invoice);
  assert.equal((await f.pay(invoice)).idempotentReplay, false);
});

test('(d) an actual transfer timeout releases the key and ignores late completion', async () => {
  const late = gate();
  let transfers = 0;
  const f = fixture({ transferTimeoutMs: 20, beforeTransfer: () => ++transfers === 1 ? late.waiting : undefined });
  const invoice = f.create();
  await f.verify(invoice);
  await assert.rejects(f.pay(invoice), hasError(503, 'TRANSPORT_FAILURE'));
  assertNoPayment(f, invoice);
  const settled = await f.pay(invoice);
  assert.equal(settled.idempotentReplay, false);
  late.release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.ledger.getBalance(PAYER), INITIAL - AMOUNT);
  assert.equal(f.ledger.getBalance(PAYEE), AMOUNT);
  assert.deepEqual(f.ledger.getReceipts(), [settled.receipt]);
});

test('the ledger rejects nonpositive amounts and zero accounts before mutating balances', async () => {
  const f = fixture();
  const invoice = f.create();
  const payment = { invoiceId: invoice.invoiceId, key: 'payment-1', payer: PAYER, payee: PAYEE, amount: AMOUNT, expiresAt: 0 };
  for (const amount of [-1n, 0n, 1, MAX_UINT256 + 1n]) {
    await assert.rejects(f.ledger.settle({ ...payment, amount }), { code: 'INVALID_AMOUNT' });
  }
  await assert.rejects(f.ledger.settle({ ...payment, payee: ZERO_ADDRESS }), { code: 'INVALID_ADDRESS' });
  assertNoPayment(f, invoice);
});

test('(d) a failed transport releases both queues for waiting requests', async () => {
  let times = 0;
  const f = fixture({ beforeTransfer: async () => { if (++times === 1) throw new Error('simulated failure'); } });
  const first = f.create();
  const second = f.create();
  await Promise.all([f.verify(first), f.verify(second)]);
  const [failed, good] = await Promise.allSettled([f.pay(first, 'shared'), f.pay(second, 'shared')]);
  assert.ok(hasError(503, 'TRANSPORT_FAILURE')(failed.reason));
  assert.equal(good.value.receipt.invoiceId, second.invoiceId);
  assert.equal((await f.pay(first, 'second-key')).idempotentReplay, false);
  assert.equal(f.ledger.getReceipts().length, 2);
});

test('ledger rejects transfers without the exact payee balance delta', async () => {
  const f = fixture();
  const invoice = f.create();
  await f.verify(invoice);
  f.ledger.setBalance(PAYEE, MAX_UINT256);
  await assert.rejects(f.pay(invoice), hasError(422, 'BALANCE_DELTA_MISMATCH'));
  assert.equal(f.ledger.getBalance(PAYER), INITIAL);
  assert.equal(f.ledger.getBalance(PAYEE), MAX_UINT256);
  assert.equal(f.engine.getInvoice(invoice.invoiceId).status, 'OPEN');
});

test('ledger conflicts retain 409 semantics at the engine boundary', async () => {
  const f = fixture({ customLedger: { settle: () => { throw new LedgerError('ALREADY_PAID', 'Ledger already settled.'); } } });
  const invoice = f.create();
  await f.verify(invoice);
  await assert.rejects(f.pay(invoice), hasError(409, 'ALREADY_PAID'));
  assertNoPayment(f, invoice);
});

test('Keccak-256 matches Ethereum and multi-block reference vectors', () => {
  assert.equal(keccak256(''), '0xc5d2460186f7233c927e7db2dcc703c0' + 'e500b653ca82273b7bfad8045d85a470');
  assert.equal(keccak256('abc'), '0x4e03657aea45a94fc7d47ba826c8d667' + 'c0d1e6e33a64a036ec44f58fa12d6c45');
  assert.equal(keccak256(Buffer.alloc(200, 0xa3)), '0x3a57666b048777f2c953dc4456f45a258' + '8e1cb6f2da760122d530ac2ce607d4a');
  const f = fixture();
  assert.equal(f.ledger.chainId, 44005);
  assert.deepEqual(f.ledger.token, { symbol: 'tUSD8', decimals: 6 });
});

test('EIP-3085 and eth_call use only the injected stub provider', async () => {
  const calls = [];
  const provider = { request: async call => { calls.push(call); return 'stub'; } };
  const transport = new JsonRpcAevumTransport({ provider, rpcUrl: 'https://rpc.example.test', explorerUrl: 'https://scan.example.test' });
  const add = { method: 'wallet_addEthereumChain', params: [{ chainId: '0xabe5', chainName: 'QDay Aevum Testnet',
    nativeCurrency: { name: 'tQDAY', symbol: 'tQDAY', decimals: 18 }, rpcUrls: ['https://rpc.example.test/'],
    blockExplorerUrls: ['https://scan.example.test/'] }] };
  assert.deepEqual(transport.buildAddChainRequest(), add);
  assert.equal(await transport.addChain(), 'stub');
  const call = transport.buildBalanceOf(PAYEE, PAYER);
  assert.equal(call.data, '0x70a08231' + PAYER.slice(2).toLowerCase().padStart(64, '0'));
  assert.equal(await transport.read(call), 'stub');
  assert.deepEqual(calls, [add, { method: 'eth_call', params: [call, 'latest'] }]);
  await assert.rejects(new JsonRpcAevumTransport({ provider }).addChain(), /Configure a public/);
  assert.throws(() => new JsonRpcAevumTransport({ rpcUrl: 'http://rpc.example.test' }), /public HTTPS/);
});

test('ABI builders encode exact tUSD8 micro-units and bytes32 arguments', () => {
  const transport = new JsonRpcAevumTransport();
  const invoiceId = keccak256('INV-0001');
  const key = keccak256('payment-1');
  const memoHash = keccak256('Artwork');
  const word = address => address.slice(2).toLowerCase().padStart(64, '0');
  const amount = AMOUNT.toString(16).padStart(64, '0');
  assert.equal(transport.buildApprove(PAYEE, OTHER, AMOUNT).data, '0x095ea7b3' + word(OTHER) + amount);
  assert.equal(transport.buildPayInvoice(OTHER, invoiceId, key).data, '0xbf4f1c31' + invoiceId.slice(2) + key.slice(2));
  assert.equal(transport.buildCancelInvoice(OTHER, invoiceId).data, '0xc0aa7e2e' + invoiceId.slice(2));
  assert.equal(transport.buildGetInvoice(OTHER, invoiceId).data, '0xcb802c8b' + invoiceId.slice(2));
  assert.equal(transport.buildGetReceipt(OTHER, invoiceId).data, '0xfcecbb61' + invoiceId.slice(2));
  assert.equal(transport.buildCreateInvoice(OTHER, { invoiceId, payee: PAYEE, amount: AMOUNT, memoHash }).data,
    '0xbc0293ea' + invoiceId.slice(2) + word(PAYEE) + word(ZERO_ADDRESS) + amount + '0'.repeat(64) + memoHash.slice(2));
  assert.throws(() => transport.buildApprove(PAYEE, OTHER, 1), TypeError);
  assert.throws(() => transport.buildPayInvoice(OTHER, 'bad', key), TypeError);
});

async function httpFixture(t) {
  const server = createApp();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path);
  const post = (path, body, headers) => fetch(base + path, { method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...headers } });
  const { merchant, accounts } = await (await get('/api/config')).json();
  const create = async (fields = {}) => (await (await post('/api/invoices', { payee: merchant.address,
    payeeName: merchant.name, payer: accounts.payer.address, amount: '125.45', ...fields })).json()).invoice;
  const verify = (invoice, name = merchant.name) => post(`/api/invoices/${invoice.invoiceId}/verify-payee`, { payeeName: name });
  const body = invoice => ({ payer: accounts.payer.address, amountMicroUsd8: invoice.amountMicroUsd8 });
  const pay = (invoice, key = 'payment-1', fields = {}) => post(`/api/invoices/${invoice.invoiceId}/pay`,
    { ...body(invoice), ...fields }, { 'Idempotency-Key': key });
  return { base, get, post, create, verify, body, pay, merchant, accounts };
}

test('HTTP serves the local workbench, config and health', async t => {
  const f = await httpFixture(t);
  assert.deepEqual(await (await f.get('/health')).json(), { status: 'ok', mode: 'simulation' });
  const response = await f.get('/');
  assert.match(response.headers.get('content-type'), /^text\/html/);
  const csp = response.headers.get('content-security-policy');
  const html = await response.text();
  assert.match(csp, /connect-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline/);
  for (const tag of ['script', 'style']) {
    const [, content] = html.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
    const digest = createHash('sha256').update(content).digest('base64');
    assert.ok(csp.includes(`'sha256-${digest}'`));
  }
  assert.match(html, /Retry Same Payment \(Idempotency Proof\)/);
  const config = await (await f.get('/api/config')).json();
  assert.equal(config.chainId, 44005);
  assert.equal(config.token.decimals, 6);
  assert.equal(config.addChainRequest.params[0].chainId, '0xabe5');
  assert.equal(config.accounts.payer.balanceMicroUsd8, String(INITIAL));
});

test('HTTP creates, lists, verifies and cancels an invoice', async t => {
  const f = await httpFixture(t);
  const create = await f.post('/api/invoices', { payee: f.merchant.address, payeeName: f.merchant.name, amount: '1.000001' });
  assert.equal(create.status, 201);
  const { invoice } = await create.json();
  assert.equal(invoice.amountMicroUsd8, '1000001');
  assert.deepEqual(await (await f.get(`/api/invoices/${invoice.invoiceId}`)).json(), { invoice });
  assert.deepEqual(await (await f.get('/api/invoices')).json(), { invoices: [invoice] });
  assert.deepEqual(await (await f.verify(invoice)).json(), { copStatus: 'EXACT_MATCH', riskWarning: null });
  const cancel = await f.post(`/api/invoices/${invoice.invoiceId}/cancel`, {});
  assert.equal((await cancel.json()).invoice.status, 'CANCELLED');
  assert.equal((await f.pay(invoice)).status, 422);
});

test('(a–c) HTTP concurrent payment, replay, and tampering preserve the exact balance delta', async t => {
  const f = await httpFixture(t);
  const invoice = await f.create();
  await f.verify(invoice);
  const responses = await Promise.all([f.pay(invoice), f.pay(invoice)]);
  assert.deepEqual(responses.map(res => res.status), [200, 200]);
  const settled = await Promise.all(responses.map(res => res.json()));
  const first = settled.find(result => !result.idempotentReplay);
  const replay = settled.find(result => result.idempotentReplay);
  assert.deepEqual(replay, { idempotentReplay: true, chargedMicroUsd8: '0', receipt: first.receipt });
  assert.equal((await f.pay(invoice, 'payment-1', { amountMicroUsd8: '1' })).status, 409);
  assert.equal((await f.pay(invoice, 'other-key')).status, 409);
  const { accounts } = await (await f.get('/api/config')).json();
  assert.equal(INITIAL - BigInt(accounts.payer.balanceMicroUsd8), AMOUNT);
  assert.equal(BigInt(accounts.payee.balanceMicroUsd8), AMOUNT);
});

test('HTTP accepts a body key and rejects conflicting or missing keys', async t => {
  const f = await httpFixture(t);
  const invoice = await f.create();
  await f.verify(invoice);
  const path = `/api/invoices/${invoice.invoiceId}/pay`;
  const body = { ...f.body(invoice), idempotencyKey: 'body-key' };
  assert.equal((await f.post(path, f.body(invoice))).status, 400);
  assert.equal((await f.post(path, body, { 'Idempotency-Key': 'header-key' })).status, 400);
  assert.equal((await f.post(path, body)).status, 200);
  const replay = await f.post(path, body, { 'Idempotency-Key': 'body-key' });
  assert.equal((await replay.json()).idempotentReplay, true);
});

test('HTTP rejects duplicate Idempotency-Key headers', async t => {
  const f = await httpFixture(t);
  const invoice = await f.create();
  const body = JSON.stringify(f.body(invoice));
  const response = await new Promise((resolve, reject) => {
    const req = request(`${f.base}/api/invoices/${invoice.invoiceId}/pay`, { method: 'POST', headers: [
      'Content-Type', 'application/json', 'Content-Length', String(Buffer.byteLength(body)), 'Idempotency-Key', 'one', 'Idempotency-Key', 'two',
    ] }, resolve);
    req.on('error', reject);
    req.end(body);
  });
  assert.equal(response.statusCode, 400);
  for await (const chunk of response) assert.match(chunk.toString(), /AMBIGUOUS_IDEMPOTENCY_KEY/);
});

test('HTTP rejects invalid JSON and media types, plus missing resources', async t => {
  const f = await httpFixture(t);
  assert.equal((await f.get('/api/invoices/missing')).status, 404);
  assert.equal((await f.get('/other')).status, 404);
  assert.equal((await f.post('/api/invoices', [])).status, 400);
  assert.equal((await fetch(`${f.base}/api/invoices`, { method: 'POST', body: '{}' })).status, 400);
  const malformed = await fetch(`${f.base}/api/invoices`, { method: 'POST', body: '{', headers: { 'Content-Type': 'application/json' } });
  assert.equal(malformed.status, 400);
});

test('HTTP caps both declared length and streamed request bodies at 16 KiB', async t => {
  const f = await httpFixture(t);
  assert.equal((await f.post('/api/invoices', { memo: 'x'.repeat(16_384) })).status, 413);
  const response = await new Promise((resolve, reject) => {
    const req = request(`${f.base}/api/invoices`, { method: 'POST', headers: { 'Content-Type': 'application/json' } }, resolve);
    req.on('error', reject);
    req.write('x'.repeat(8192));
    req.end('x'.repeat(8193));
  });
  assert.equal(response.statusCode, 413);
  response.resume();
  await once(response, 'end');
  assert.deepEqual(await (await f.get('/api/invoices')).json(), { invoices: [] });
});

test('workbench handlers verify the payee and display a matching zero-debit replay', { timeout: 5000 }, async t => {
  const f = await httpFixture(t);
  const html = await (await f.get('/')).text();
  const ready = gate();
  const nodes = new Map();
  class Element {
    children = [];
    listeners = new Map();
    append(...children) { this.children.push(...children); }
    add(child) { this.append(child); }
    replaceChildren() { this.children = []; }
    addEventListener(event, listener) { this.listeners.set(event, listener); }
  }
  function byId(id) {
    if (!nodes.has(id)) nodes.set(id, new Element());
    return nodes.get(id);
  }
  Object.defineProperty(byId('chain-request'), 'textContent', { set: () => ready.release() });
  new Script(html.match(/<script>([\s\S]+)<\/script>/)[1]).runInNewContext({
    document: { getElementById: byId, createElement: () => new Element() },
    Option: class { constructor(text, value) { this.text = text; this.value = value; } },
    fetch: (path, options) => fetch(f.base + path, options),
    crypto: globalThis.crypto,
  });
  await ready.waiting;
  const invoke = (id, event) => byId(id).listeners.get(event)({ preventDefault() {} });
  byId('amount').value = '125.45';
  byId('memo').value = 'Artwork';
  await invoke('create', 'submit');
  byId('verify-name').value = 'Northstar Studios';
  await invoke('verify', 'submit');
  assert.equal(byId('pay').disabled, true);
  assert.match(byId('cop').textContent, /does not match/);
  byId('verify-name').value = 'Northstar Design';
  await invoke('verify', 'submit');
  assert.equal(byId('pay').disabled, false);
  await invoke('pay', 'click');
  assert.equal(byId('first-debit').textContent, '125.450000 tUSD8');
  assert.equal(byId('balance').textContent, '2374.550000');
  assert.equal(byId('retry').disabled, false);
  const { invoices: [invoice] } = await (await f.get('/api/invoices')).json();
  await invoke('retry', 'click');
  assert.equal(byId('retry-debit').textContent, '0.000000 tUSD8');
  assert.equal(byId('retry-hash').textContent, `Retry tx hash ${invoice.receipt.txHash}`);
  assert.equal(byId('balance').textContent, '2374.550000');
  assert.equal(byId('receipts').children.length, 1);
});

test('workbench clears stale local key on 409 ALREADY_PAID and adopts the authoritative receipt for retry', { timeout: 5000 }, async t => {
  const f = await httpFixture(t);
  const html = await (await f.get('/')).text();
  const scriptSource = html.match(/<script>([\s\S]+)<\/script>/)[1];
  async function openWorkbench() {
    const ready = gate();
    const nodes = new Map();
    class Element {
      children = [];
      listeners = new Map();
      append(...children) { this.children.push(...children); }
      add(child) { this.append(child); }
      replaceChildren() { this.children = []; }
      addEventListener(event, listener) { this.listeners.set(event, listener); }
    }
    function byId(id) {
      if (!nodes.has(id)) nodes.set(id, new Element());
      return nodes.get(id);
    }
    Object.defineProperty(byId('chain-request'), 'textContent', { set: () => ready.release() });
    new Script(scriptSource).runInNewContext({
      document: { getElementById: byId, createElement: () => new Element() },
      Option: class { constructor(text, value) { this.text = text; this.value = value; } },
      fetch: (path, options) => fetch(f.base + path, options),
      crypto: globalThis.crypto,
    });
    await ready.waiting;
    return { byId, invoke: (id, event) => byId(id).listeners.get(event)({ preventDefault() {} }) };
  }

  const tabA = await openWorkbench();
  tabA.byId('amount').value = '125.45';
  tabA.byId('memo').value = 'Dual tab';
  await tabA.invoke('create', 'submit');
  tabA.byId('verify-name').value = 'Northstar Design';
  await tabA.invoke('verify', 'submit');

  const tabB = await openWorkbench();
  assert.equal(tabB.byId('pay').disabled, false);

  await tabA.invoke('pay', 'click');
  assert.equal(tabA.byId('first-debit').textContent, '125.450000 tUSD8');

  await tabB.invoke('pay', 'click');
  assert.equal(tabB.byId('first-debit').textContent, '125.450000 tUSD8');
  assert.equal(tabB.byId('receipts').children.length, 1);
  assert.equal(tabB.byId('pay').disabled, true);
  assert.equal(tabB.byId('retry').disabled, false);
  assert.equal(tabB.byId('balance').textContent, '2374.550000');

  const { invoices: [invoice] } = await (await f.get('/api/invoices')).json();
  await tabB.invoke('retry', 'click');
  assert.equal(tabB.byId('retry-debit').textContent, '0.000000 tUSD8');
  assert.equal(tabB.byId('retry-hash').textContent, `Retry tx hash ${invoice.receipt.txHash}`);
  assert.equal(tabB.byId('balance').textContent, '2374.550000');
});

test('(f) the page has no unsafe DOM sink or external resources and the script parses', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.equal(html.split('inner' + 'HTML').length - 1, 0);
  assert.doesNotMatch(html, /(?:src|href)\s*=\s*["'](?:https?:)?\/\//i);
  assert.doesNotThrow(() => new Script(html.match(/<script>([\s\S]+)<\/script>/)[1]));
});

test('(g) source and docs scan finds no embedded credentials, dotenv references, or private paths', () => {
  const patterns = [
    /(?<![a-f\d])(?:0x)?[a-f\d]{64}(?![a-f\d])/i,
    /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+)\b/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /\b(?:mnemonic|seedPhrase|privateKey|apiKey|accessToken|bearerToken|clientSecret|password)\s*["']?\s*[:=]\s*["'][^"']+["']/i,
    new RegExp('(?:^|[\\s\'"/])\\.' + 'env(?:\\b|_)', 'm'),
    /[A-Z]:[\\/](?:Users|work)[\\/]|(?:^|["'])\/(?:home|mnt|Users)\/[^/]+/im,
  ];
  function scan(url) {
    if (url.pathname.endsWith('/')) {
      for (const entry of readdirSync(url, { withFileTypes: true })) {
        assert.ok(entry.isDirectory() || entry.isFile(), 'Only regular files and directories belong in the source tree.');
        assert.ok(!entry.name.toLowerCase().startsWith('.' + 'env'), 'Dotenv files are prohibited.');
        scan(new URL(encodeURIComponent(entry.name) + (entry.isDirectory() ? '/' : ''), url));
      }
    } else {
      const source = readFileSync(url, 'utf8');
      for (const pattern of patterns) {
        assert.ok(!pattern.test(source), `Unexpected sensitive literal in ${url.pathname.split('/').at(-1)}`);
      }
    }
  }
  scan(new URL('../', import.meta.url));
});
