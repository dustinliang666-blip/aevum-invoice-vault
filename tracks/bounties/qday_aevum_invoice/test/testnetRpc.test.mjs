import assert from 'node:assert/strict';
import test from 'node:test';
import { keccak256, ZERO_ADDRESS } from '../src/chain/aevumAdapter.mjs';
import {
  AEVUM_TESTNET_CONFIG,
  buildExplorerAddressUrl,
  buildExplorerTxUrl,
  CHAIN_ID,
  CHAIN_ID_HEX,
  DEFAULT_EXPLORER_URL,
  DEFAULT_RPC_URL,
  DEFAULT_WS_URL,
  DISCORD_FAUCET_INVITE,
  DORAHACKS_DEMO_DAY,
  DORAHACKS_SUBMISSION_CUTOFF,
  DORAHACKS_TRACK,
  DORAHACKS_TRACK_ID,
  EXPLORER_API_URL,
  NATIVE_TOKEN,
  NATIVE_TOKEN_DECIMALS,
  normalizeAddress,
  normalizePublicHttpsBaseUrl,
  normalizeTxHash,
  TUSD8_CONTRACT,
  TUSD8_DECIMALS,
  WEB_FAUCET_URL,
} from '../src/aevum/testnetConfig.mjs';
import {
  assertAevumChainId,
  getChainId,
  getTransactionReceipt,
  INVOICE_PAID_EVENT_SIGNATURE,
  INVOICE_PAID_EVENT_TOPIC,
  parseInvoicePaidLogs,
  parseTusd8TransferLogs,
  READ_ONLY_RPC_METHODS,
  RpcVerificationError,
  TRANSFER_EVENT_SIGNATURE,
  TRANSFER_EVENT_TOPIC,
  verifyInvoiceSettlementTx,
  verifyVaultSettlementReceipt,
  verifyVaultSettlementTx,
} from '../src/aevum/rpcClient.mjs';

const PAYEE = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
const PAYER = '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359';
const OTHER = '0x1000000000000000000000000000000000000001';
const ALT_TOKEN = '0x2000000000000000000000000000000000000002';
const VAULT = '0x3000000000000000000000000000000000000003';
const SPOOF_VAULT = '0x4000000000000000000000000000000000000004';
const INVOICE_ID = keccak256('INV-0001');
const OTHER_INVOICE_ID = keccak256('INV-0002');
const IDEMPOTENCY_KEY = keccak256('payment-1');
const OTHER_IDEMPOTENCY_KEY = keccak256('payment-2');
const PAID_AT = 1_800_000_123n;
const TX_HASH = '0x' + 'ab'.repeat(32);
const BLOCK_HASH = '0x' + 'cd'.repeat(32);
const AMOUNT_MICRO = 125_450_000n;

function topicAddress(address) {
  return '0x' + '0'.repeat(24) + address.slice(2).toLowerCase();
}

function uint256Word(amount) {
  return '0x' + amount.toString(16).padStart(64, '0');
}

function abiWordAddress(address) {
  return '0'.repeat(24) + address.slice(2).toLowerCase();
}

function abiWordUint256(value) {
  return value.toString(16).padStart(64, '0');
}

function makeInvoicePaidLog({
  vaultAddress = VAULT,
  invoiceId = INVOICE_ID,
  idempotencyKey = IDEMPOTENCY_KEY,
  payer = PAYER,
  payee = PAYEE,
  amountMicro = AMOUNT_MICRO,
  paidAt = PAID_AT,
  logIndex = '0x1',
} = {}) {
  return {
    address: vaultAddress,
    topics: [INVOICE_PAID_EVENT_TOPIC, invoiceId, idempotencyKey, topicAddress(payer)],
    data: '0x' + abiWordAddress(payee) + abiWordUint256(amountMicro) + abiWordUint256(paidAt),
    logIndex,
  };
}

function makeTransferLog({ contractAddress = TUSD8_CONTRACT, from = PAYER, to = PAYEE, amountMicro = AMOUNT_MICRO, logIndex = '0x0' } = {}) {
  return {
    address: contractAddress,
    topics: [TRANSFER_EVENT_TOPIC, topicAddress(from), topicAddress(to)],
    data: uint256Word(amountMicro),
    logIndex,
  };
}

function makeRpcMock({ chainId = CHAIN_ID_HEX, receipt, httpStatus = 200, rpcError = null, invalidJson = false, rawPayload = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, method: body.method, params: body.params, headers: init.headers });
    return {
      ok: httpStatus >= 200 && httpStatus < 300,
      status: httpStatus,
      async json() {
        if (invalidJson) throw new SyntaxError('Unexpected end of JSON');
        if (rawPayload !== null) return rawPayload;
        if (rpcError) return { jsonrpc: '2.0', id: body.id, error: rpcError };
        if (body.method === 'eth_chainId') return { jsonrpc: '2.0', id: body.id, result: chainId };
        if (body.method === 'eth_getTransactionReceipt') return { jsonrpc: '2.0', id: body.id, result: receipt };
        throw new Error(`Unexpected RPC method: ${body.method}`);
      },
    };
  };
  return { fetchImpl, calls };
}

test('testnetConfig exposes frozen verified QDay Aevum constants and DoraHacks metadata', () => {
  assert.equal(CHAIN_ID, 44005);
  assert.equal(CHAIN_ID_HEX, '0xabe5');
  assert.equal(DEFAULT_RPC_URL, 'https://rpc-test.qday.info');
  assert.equal(DEFAULT_WS_URL, 'wss://rpc-test.qday.info');
  assert.equal(DEFAULT_EXPLORER_URL, 'https://explorer-test.qday.info');
  assert.equal(EXPLORER_API_URL, 'https://explorer-test.qday.info/api');
  assert.equal(NATIVE_TOKEN, 'tQDAY');
  assert.equal(NATIVE_TOKEN_DECIMALS, 18);
  assert.equal(TUSD8_CONTRACT, '0x456569838f1d43009A91ebA4263147Afd7233483');
  assert.equal(TUSD8_DECIMALS, 6);
  assert.equal(WEB_FAUCET_URL, 'https://faucet.qday.info/en');
  assert.equal(DISCORD_FAUCET_INVITE, 'https://discord.gg/bYPhjmrSfK');
  assert.equal(DORAHACKS_TRACK, 'Invoice Payments');
  assert.equal(DORAHACKS_TRACK_ID, 4725);
  assert.equal(DORAHACKS_SUBMISSION_CUTOFF, '2026-12-11 16:00 CST');
  assert.equal(DORAHACKS_DEMO_DAY, '2026-12-15 14:00 CST');
  assert.equal(Object.isFrozen(AEVUM_TESTNET_CONFIG), true);
  assert.equal(Object.isFrozen(AEVUM_TESTNET_CONFIG.tusd8), true);
  assert.throws(() => { AEVUM_TESTNET_CONFIG.chainId = 1; }, TypeError);
  assert.deepEqual(READ_ONLY_RPC_METHODS, ['eth_chainId', 'eth_getTransactionReceipt']);
});

test('explorer URL builders format canonical tx and address URLs and reject malformed inputs', () => {
  const upperTx = TX_HASH.toUpperCase().replace('0X', '0x');
  assert.equal(normalizeTxHash(upperTx), TX_HASH);
  assert.equal(normalizeAddress(PAYEE.toLowerCase()), PAYEE);
  assert.equal(
    buildExplorerTxUrl(upperTx, 'https://explorer-test.qday.info/'),
    `https://explorer-test.qday.info/tx/${TX_HASH}`,
  );
  assert.equal(
    buildExplorerAddressUrl(PAYEE.toLowerCase()),
    `https://explorer-test.qday.info/address/${PAYEE}`,
  );

  for (const badTx of ['', '0x1234', TX_HASH.slice(0, -1), `${TX_HASH}0`, 'zz'.repeat(32)]) {
    assert.throws(() => buildExplorerTxUrl(badTx), TypeError);
  }
  for (const badAddr of ['', '0x1234', PAYEE.replace('aA', 'aa'), 42]) {
    assert.throws(() => buildExplorerAddressUrl(badAddr), TypeError);
  }
  for (const badUrl of ['', 'http://explorer-test.qday.info', 'not-a-url', 'https://user:pass@explorer-test.qday.info', 'https://explorer-test.qday.info?q=1']) {
    assert.throws(() => normalizePublicHttpsBaseUrl(badUrl, 'Explorer URL'), TypeError);
  }
});

test('getChainId and assertAevumChainId enforce chain 44005 / 0xabe5 and reject other chains', async () => {
  const okMock = makeRpcMock({ chainId: '0xABE5' });
  assert.equal(await getChainId({ fetchImpl: okMock.fetchImpl }), 44005);
  assert.deepEqual(await assertAevumChainId({ fetchImpl: okMock.fetchImpl }), {
    chainId: 44005,
    chainIdHex: '0xabe5',
  });
  assert.equal(okMock.calls[0].url, DEFAULT_RPC_URL);
  assert.equal(okMock.calls[0].method, 'eth_chainId');

  const wrongMock = makeRpcMock({ chainId: '0x1' });
  await assert.rejects(
    assertAevumChainId({ fetchImpl: wrongMock.fetchImpl }),
    err => err instanceof RpcVerificationError && err.code === 'CHAIN_ID_MISMATCH',
  );
});

test('getTransactionReceipt returns null for pending transactions, validates txHash, and enforces receipt.transactionHash equality', async () => {
  const pendingMock = makeRpcMock({ receipt: null });
  assert.equal(await getTransactionReceipt(TX_HASH, { fetchImpl: pendingMock.fetchImpl }), null);
  await assert.rejects(getTransactionReceipt('0xbad', { fetchImpl: pendingMock.fetchImpl }), TypeError);

  const upperReceipt = {
    transactionHash: TX_HASH.toUpperCase().replace('0X', '0x'),
    status: '0x1',
  };
  const okMock = makeRpcMock({ receipt: upperReceipt });
  assert.deepEqual(await getTransactionReceipt(TX_HASH, { fetchImpl: okMock.fetchImpl }), upperReceipt);

  const missingHashMock = makeRpcMock({ receipt: { status: '0x1' } });
  await assert.rejects(
    getTransactionReceipt(TX_HASH, { fetchImpl: missingHashMock.fetchImpl }),
    err => err instanceof RpcVerificationError
      && err.code === 'RECEIPT_TX_HASH_MISSING'
      && err.details.expectedTxHash === TX_HASH,
  );

  const malformedHashMock = makeRpcMock({ receipt: { transactionHash: '0x1234', status: '0x1' } });
  await assert.rejects(
    getTransactionReceipt(TX_HASH, { fetchImpl: malformedHashMock.fetchImpl }),
    err => err instanceof RpcVerificationError && err.code === 'INVALID_RPC_RESPONSE',
  );

  for (const missingHash of [null, '', '   ']) {
    const mock = makeRpcMock({ receipt: { transactionHash: missingHash, status: '0x1' } });
    await assert.rejects(
      getTransactionReceipt(TX_HASH, { fetchImpl: mock.fetchImpl }),
      err => err instanceof RpcVerificationError
        && err.code === 'RECEIPT_TX_HASH_MISSING'
        && err.details.expectedTxHash === TX_HASH,
    );
  }

  for (const nonStringHash of [12345, 0, true, {}, []]) {
    const mock = makeRpcMock({ receipt: { transactionHash: nonStringHash, status: '0x1' } });
    await assert.rejects(
      getTransactionReceipt(TX_HASH, { fetchImpl: mock.fetchImpl }),
      err => err instanceof RpcVerificationError
        && err.code === 'INVALID_RPC_RESPONSE'
        && err.details.expectedTxHash === TX_HASH
        && err.details.rawTransactionHash === nonStringHash,
    );
  }

  const otherHash = '0x' + 'ef'.repeat(32);
  const mismatchMock = makeRpcMock({ receipt: { transactionHash: otherHash, status: '0x1' } });
  await assert.rejects(
    getTransactionReceipt(TX_HASH, { fetchImpl: mismatchMock.fetchImpl }),
    err => err instanceof RpcVerificationError
      && err.code === 'RECEIPT_TX_HASH_MISMATCH'
      && err.details.expectedTxHash === TX_HASH
      && err.details.actualTxHash === otherHash,
  );
});

test('verifyInvoiceSettlementTx rejects pending (null) and reverted (0x0) receipts', async () => {
  const pendingMock = makeRpcMock({ receipt: null });
  await assert.rejects(
    verifyInvoiceSettlementTx(TX_HASH, {
      expectedPayee: PAYEE,
      expectedAmountMicro: AMOUNT_MICRO,
      fetchImpl: pendingMock.fetchImpl,
    }),
    err => err instanceof RpcVerificationError && err.code === 'TX_PENDING',
  );

  const revertedMock = makeRpcMock({
    receipt: { transactionHash: TX_HASH, status: '0x0', blockNumber: '0x10', logs: [makeTransferLog()] },
  });
  await assert.rejects(
    verifyInvoiceSettlementTx(TX_HASH, {
      expectedPayee: PAYEE,
      expectedAmountMicro: AMOUNT_MICRO,
      fetchImpl: revertedMock.fetchImpl,
    }),
    err => err instanceof RpcVerificationError && err.code === 'TX_REVERTED',
  );

  const oddStatusMock = makeRpcMock({
    receipt: { transactionHash: TX_HASH, status: '0x2', blockNumber: '0x10', logs: [makeTransferLog()] },
  });
  await assert.rejects(
    verifyInvoiceSettlementTx(TX_HASH, {
      expectedPayee: PAYEE,
      expectedAmountMicro: AMOUNT_MICRO,
      fetchImpl: oddStatusMock.fetchImpl,
    }),
    err => err instanceof RpcVerificationError && err.code === 'INVALID_RECEIPT_STATUS',
  );
});

test('verifyInvoiceSettlementTx rejects missing, malformed, or mismatched receipt.transactionHash', async () => {
  const missingMock = makeRpcMock({
    receipt: { status: '0x1', blockNumber: '0x10', logs: [makeTransferLog()] },
  });
  await assert.rejects(
    verifyInvoiceSettlementTx(TX_HASH, {
      expectedPayee: PAYEE,
      expectedAmountMicro: AMOUNT_MICRO,
      fetchImpl: missingMock.fetchImpl,
    }),
    err => err instanceof RpcVerificationError && err.code === 'RECEIPT_TX_HASH_MISSING',
  );

  const malformedMock = makeRpcMock({
    receipt: { transactionHash: 'not-a-hash', status: '0x1', blockNumber: '0x10', logs: [makeTransferLog()] },
  });
  await assert.rejects(
    verifyInvoiceSettlementTx(TX_HASH, {
      expectedPayee: PAYEE,
      expectedAmountMicro: AMOUNT_MICRO,
      fetchImpl: malformedMock.fetchImpl,
    }),
    err => err instanceof RpcVerificationError && err.code === 'INVALID_RPC_RESPONSE',
  );

  const numericMock = makeRpcMock({
    receipt: { transactionHash: 12345, status: '0x1', blockNumber: '0x10', logs: [makeTransferLog()] },
  });
  await assert.rejects(
    verifyInvoiceSettlementTx(TX_HASH, {
      expectedPayee: PAYEE,
      expectedAmountMicro: AMOUNT_MICRO,
      fetchImpl: numericMock.fetchImpl,
    }),
    err => err instanceof RpcVerificationError
      && err.code === 'INVALID_RPC_RESPONSE'
      && err.details.rawTransactionHash === 12345,
  );

  const otherHash = '0x' + 'ef'.repeat(32);
  const mismatchMock = makeRpcMock({
    receipt: { transactionHash: otherHash, status: '0x1', blockNumber: '0x10', logs: [makeTransferLog()] },
  });
  await assert.rejects(
    verifyInvoiceSettlementTx(TX_HASH, {
      expectedPayee: PAYEE,
      expectedAmountMicro: AMOUNT_MICRO,
      fetchImpl: mismatchMock.fetchImpl,
    }),
    err => err instanceof RpcVerificationError
      && err.code === 'RECEIPT_TX_HASH_MISMATCH'
      && err.details.expectedTxHash === TX_HASH
      && err.details.actualTxHash === otherHash,
  );
});

test('verifyInvoiceSettlementTx settles exact BigInt 6-decimal tUSD8 match and returns explorer URLs', async () => {
  assert.equal(TRANSFER_EVENT_TOPIC, keccak256(TRANSFER_EVENT_SIGNATURE));
  const receipt = {
    transactionHash: TX_HASH.toUpperCase().replace('0X', '0x'),
    status: '0x1',
    blockNumber: '0x2a',
    blockHash: BLOCK_HASH,
    transactionIndex: '0x3',
    logs: [makeTransferLog({ contractAddress: TUSD8_CONTRACT.toLowerCase(), from: PAYER.toLowerCase(), to: PAYEE.toLowerCase() })],
  };
  const { fetchImpl, calls } = makeRpcMock({ receipt });
  const result = await verifyInvoiceSettlementTx(TX_HASH, {
    expectedPayee: PAYEE,
    expectedAmountMicro: AMOUNT_MICRO,
    expectedPayer: PAYER,
    fetchImpl,
  });

  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(c => c.method), ['eth_chainId', 'eth_getTransactionReceipt']);
  assert.equal(result.verified, true);
  assert.equal(result.txHash, TX_HASH);
  assert.equal(result.chainId, 44005);
  assert.equal(result.chainIdHex, '0xabe5');
  assert.equal(result.blockNumber, 42);
  assert.equal(result.blockHash, BLOCK_HASH);
  assert.equal(result.transactionIndex, 3);
  assert.equal(result.contractAddress, TUSD8_CONTRACT);
  assert.equal(result.payee, PAYEE);
  assert.equal(result.payer, PAYER);
  assert.equal(result.amountMicro, AMOUNT_MICRO);
  assert.equal(result.amountMicroUsd8, '125450000');
  assert.equal(result.formattedAmount, '125.450000');
  assert.equal(result.matchedLogIndex, 0);
  assert.equal(result.explorerTxUrl, `https://explorer-test.qday.info/tx/${TX_HASH}`);
  assert.equal(result.explorerPayeeUrl, `https://explorer-test.qday.info/address/${PAYEE}`);
});

test('verifyInvoiceSettlementTx rejects wrong token contract logs', async () => {
  const { fetchImpl } = makeRpcMock({
    receipt: {
      transactionHash: TX_HASH,
      status: '0x1',
      blockNumber: '0x1',
      logs: [makeTransferLog({ contractAddress: ALT_TOKEN })],
    },
  });
  await assert.rejects(
    verifyInvoiceSettlementTx(TX_HASH, {
      expectedPayee: PAYEE,
      expectedAmountMicro: AMOUNT_MICRO,
      fetchImpl,
    }),
    err => err instanceof RpcVerificationError && err.code === 'TOKEN_TRANSFER_NOT_FOUND',
  );
});

test('verifyInvoiceSettlementTx rejects underpayment in BigInt micro-units', async () => {
  const { fetchImpl } = makeRpcMock({
    receipt: {
      transactionHash: TX_HASH,
      status: '0x1',
      blockNumber: '0x1',
      logs: [makeTransferLog({ amountMicro: AMOUNT_MICRO - 1n })],
    },
  });
  await assert.rejects(
    verifyInvoiceSettlementTx(TX_HASH, {
      expectedPayee: PAYEE,
      expectedAmountMicro: AMOUNT_MICRO,
      fetchImpl,
    }),
    err => err instanceof RpcVerificationError
      && err.code === 'UNDERPAYMENT'
      && err.details.observedMaxAmountMicro === String(AMOUNT_MICRO - 1n),
  );
});

test('verifyInvoiceSettlementTx handles large BigInt amounts above MAX_SAFE_INTEGER without rounding', async () => {
  const hugeAmount = 9_007_199_254_740_993_000_001n;
  const { fetchImpl } = makeRpcMock({
    receipt: {
      transactionHash: TX_HASH,
      status: '0x1',
      blockNumber: '0x5',
      logs: [makeTransferLog({ amountMicro: hugeAmount })],
    },
  });
  const result = await verifyInvoiceSettlementTx(TX_HASH, {
    expectedPayee: PAYEE,
    expectedAmountMicro: hugeAmount.toString(),
    fetchImpl,
  });
  assert.equal(result.amountMicro, hugeAmount);
  assert.equal(result.formattedAmount, '9007199254740993.000001');
});

test('multi-log matching ignores unrelated events and selects matching transfer', async () => {
  const { fetchImpl } = makeRpcMock({
    receipt: {
      transactionHash: TX_HASH,
      status: '0x1',
      blockNumber: '0x7',
      logs: [
        { address: ALT_TOKEN, topics: [TRANSFER_EVENT_TOPIC, topicAddress(PAYER), topicAddress(PAYEE)], data: uint256Word(AMOUNT_MICRO), logIndex: '0x0' },
        { address: TUSD8_CONTRACT, topics: [keccak256('Approval(address,address,uint256)'), topicAddress(PAYER), topicAddress(OTHER)], data: uint256Word(AMOUNT_MICRO), logIndex: '0x1' },
        makeTransferLog({ from: PAYER, to: OTHER, amountMicro: 500_000n, logIndex: '0x2' }),
        makeTransferLog({ from: OTHER, to: PAYEE, amountMicro: AMOUNT_MICRO, logIndex: '0x3' }),
        makeTransferLog({ from: PAYER, to: PAYEE, amountMicro: AMOUNT_MICRO, logIndex: '0x4' }),
      ],
    },
  });

  const withoutPayerFilter = parseTusd8TransferLogs(
    { logs: [makeTransferLog({ from: OTHER, to: PAYEE, logIndex: 1 }), makeTransferLog({ from: PAYER, to: PAYEE, logIndex: 2 })] },
    { expectedTo: PAYEE, expectedMinAmountMicro: AMOUNT_MICRO },
  );
  assert.equal(withoutPayerFilter.matchedTransfers.length, 2);
  assert.equal(withoutPayerFilter.totalMatchedMicro, AMOUNT_MICRO * 2n);

  const verified = await verifyInvoiceSettlementTx(TX_HASH, {
    expectedPayee: PAYEE,
    expectedPayer: PAYER,
    expectedAmountMicro: AMOUNT_MICRO,
    fetchImpl,
  });
  assert.equal(verified.matchedLogIndex, 4);
  assert.equal(verified.payer, PAYER);
  assert.equal(verified.transfers.length, 3);
});

test('optional expectedPayer rejects transfer from an unexpected sender', async () => {
  const { fetchImpl } = makeRpcMock({
    receipt: {
      transactionHash: TX_HASH,
      status: '0x1',
      blockNumber: '0x8',
      logs: [makeTransferLog({ from: OTHER, to: PAYEE, amountMicro: AMOUNT_MICRO })],
    },
  });
  await assert.rejects(
    verifyInvoiceSettlementTx(TX_HASH, {
      expectedPayee: PAYEE,
      expectedPayer: PAYER,
      expectedAmountMicro: AMOUNT_MICRO,
      fetchImpl,
    }),
    err => err instanceof RpcVerificationError && err.code === 'TRANSFER_PARTICIPANT_MISMATCH',
  );
});

test('parseTusd8TransferLogs rejects malformed topics, dirty padding, malformed data, and invalid options', () => {
  assert.throws(() => parseTusd8TransferLogs(null), TypeError);
  assert.throws(() => parseTusd8TransferLogs({ logs: [] }, { contractAddress: ZERO_ADDRESS }), TypeError);
  assert.throws(() => parseTusd8TransferLogs({ logs: [] }, { expectedMinAmountMicro: -1n }), TypeError);
  assert.throws(() => parseTusd8TransferLogs({ logs: [] }, { expectedMinAmountMicro: 1.5 }), TypeError);

  assert.throws(() => parseTusd8TransferLogs({
    logs: [{
      address: TUSD8_CONTRACT,
      topics: [TRANSFER_EVENT_TOPIC, '0x' + '1'.repeat(24) + PAYER.slice(2), topicAddress(PAYEE)],
      data: uint256Word(AMOUNT_MICRO),
    }],
  }), err => err instanceof RpcVerificationError && err.code === 'MALFORMED_TRANSFER_LOG');

  assert.throws(() => parseTusd8TransferLogs({
    logs: [{
      address: TUSD8_CONTRACT,
      topics: [TRANSFER_EVENT_TOPIC, topicAddress(PAYER), topicAddress(PAYEE)],
      data: '0x1234',
    }],
  }), err => err instanceof RpcVerificationError && err.code === 'MALFORMED_TRANSFER_LOG');

  assert.throws(() => parseTusd8TransferLogs({
    logs: [{
      address: TUSD8_CONTRACT,
      topics: [TRANSFER_EVENT_TOPIC, topicAddress(PAYER), topicAddress(PAYEE)],
      data: uint256Word(AMOUNT_MICRO),
      logIndex: '0x' + 'ff'.repeat(8),
    }],
  }), err => err instanceof RpcVerificationError && err.code === 'MALFORMED_TRANSFER_LOG');
});

test('RPC client propagates HTTP errors, JSON-RPC errors, and invalid payloads cleanly', async () => {
  await assert.rejects(
    getChainId({ fetchImpl: makeRpcMock({ httpStatus: 502 }).fetchImpl }),
    err => err instanceof RpcVerificationError && err.code === 'RPC_HTTP_ERROR' && err.details.status === 502,
  );
  await assert.rejects(
    getChainId({ fetchImpl: makeRpcMock({ invalidJson: true }).fetchImpl }),
    err => err instanceof RpcVerificationError && err.code === 'INVALID_RPC_RESPONSE',
  );
  await assert.rejects(
    getChainId({ fetchImpl: makeRpcMock({ rawPayload: [] }).fetchImpl }),
    err => err instanceof RpcVerificationError && err.code === 'INVALID_RPC_RESPONSE',
  );
  await assert.rejects(
    getChainId({ fetchImpl: makeRpcMock({ rawPayload: { jsonrpc: '2.0', id: 1 } }).fetchImpl }),
    err => err instanceof RpcVerificationError && err.code === 'INVALID_RPC_RESPONSE',
  );
  await assert.rejects(
    getChainId({ fetchImpl: makeRpcMock({ rpcError: { code: -32602, message: 'invalid params' } }).fetchImpl }),
    err => err instanceof RpcVerificationError && err.code === 'RPC_ERROR' && err.message === 'invalid params',
  );
  await assert.rejects(
    getChainId({ fetchImpl: makeRpcMock({ chainId: '0x' + 'ff'.repeat(8) }).fetchImpl }),
    err => err instanceof RpcVerificationError && err.code === 'INVALID_RPC_RESPONSE',
  );
  await assert.rejects(
    getTransactionReceipt(TX_HASH, { fetchImpl: makeRpcMock({ receipt: 'bad' }).fetchImpl }),
    err => err instanceof RpcVerificationError && err.code === 'INVALID_RPC_RESPONSE',
  );
});

test('RPC client rejects invalid fetchImpl, timeoutMs, and non-positive expectedAmountMicro', async () => {
  await assert.rejects(getChainId({ fetchImpl: null }), TypeError);
  await assert.rejects(getChainId({ fetchImpl: makeRpcMock().fetchImpl, timeoutMs: 0 }), TypeError);
  await assert.rejects(
    verifyInvoiceSettlementTx(TX_HASH, {
      expectedPayee: PAYEE,
      expectedAmountMicro: 0n,
      fetchImpl: makeRpcMock().fetchImpl,
    }),
    TypeError,
  );
  await assert.rejects(
    verifyInvoiceSettlementTx(TX_HASH, {
      expectedPayee: PAYEE,
      expectedAmountMicro: 12.5,
      fetchImpl: makeRpcMock().fetchImpl,
    }),
    TypeError,
  );
});

test('verifyInvoiceSettlementTx works without optional expectedPayer and explorerUrl uses defaults', async () => {
  const { fetchImpl } = makeRpcMock({
    receipt: {
      transactionHash: TX_HASH,
      status: '0x1',
      logs: [makeTransferLog({ from: OTHER, to: PAYEE, amountMicro: AMOUNT_MICRO })],
    },
  });
  const result = await verifyInvoiceSettlementTx(TX_HASH, {
    expectedPayee: PAYEE,
    expectedAmountMicro: AMOUNT_MICRO,
    fetchImpl,
  });
  assert.equal(result.blockNumber, null);
  assert.equal(result.transactionIndex, null);
  assert.equal(result.blockHash, null);
  assert.equal(result.payer, OTHER);
  assert.equal(result.explorerTxUrl, `https://explorer-test.qday.info/tx/${TX_HASH}`);
});

test('verifyVaultSettlementTx validates paired InvoicePaid and exact tUSD8 Transfer in the same confirmed receipt', async () => {
  assert.equal(
    INVOICE_PAID_EVENT_SIGNATURE,
    'InvoicePaid(bytes32,bytes32,address,address,uint256,uint256)',
  );
  assert.equal(INVOICE_PAID_EVENT_TOPIC, keccak256(INVOICE_PAID_EVENT_SIGNATURE));

  const receipt = {
    transactionHash: TX_HASH.toUpperCase().replace('0X', '0x'),
    status: '0x1',
    blockNumber: '0x64',
    blockHash: BLOCK_HASH,
    transactionIndex: '0x2',
    logs: [
      makeTransferLog({
        contractAddress: TUSD8_CONTRACT.toLowerCase(),
        from: PAYER.toLowerCase(),
        to: PAYEE.toLowerCase(),
        amountMicro: AMOUNT_MICRO,
        logIndex: '0x0',
      }),
      makeInvoicePaidLog({
        vaultAddress: VAULT.toLowerCase(),
        invoiceId: INVOICE_ID.toUpperCase().replace('0X', '0x'),
        idempotencyKey: IDEMPOTENCY_KEY.toUpperCase().replace('0X', '0x'),
        payer: PAYER.toLowerCase(),
        payee: PAYEE.toLowerCase(),
        amountMicro: AMOUNT_MICRO,
        paidAt: PAID_AT,
        logIndex: '0x1',
      }),
    ],
  };
  const { fetchImpl, calls } = makeRpcMock({ receipt });
  const result = await verifyVaultSettlementTx(TX_HASH, {
    vaultAddress: VAULT.toLowerCase(),
    expectedInvoiceId: INVOICE_ID,
    expectedIdempotencyKey: IDEMPOTENCY_KEY,
    expectedPayer: PAYER,
    expectedPayee: PAYEE,
    expectedAmountMicro: AMOUNT_MICRO,
    fetchImpl,
  });

  const packedHex = BigInt(CHAIN_ID).toString(16).padStart(64, '0')
    + VAULT.slice(2).toLowerCase()
    + INVOICE_ID.slice(2).toLowerCase()
    + IDEMPOTENCY_KEY.slice(2).toLowerCase()
    + PAYER.slice(2).toLowerCase()
    + PAYEE.slice(2).toLowerCase()
    + AMOUNT_MICRO.toString(16).padStart(64, '0')
    + PAID_AT.toString(16).padStart(64, '0');
  const expectedReceiptHash = keccak256(Uint8Array.from(packedHex.match(/../g), b => Number.parseInt(b, 16)));

  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(c => c.method), ['eth_chainId', 'eth_getTransactionReceipt']);
  assert.equal(result.verified, true);
  assert.equal(result.settlementType, 'vault');
  assert.equal(result.chainId, 44005);
  assert.equal(result.chainIdHex, '0xabe5');
  assert.equal(result.txHash, TX_HASH);
  assert.equal(result.blockNumber, 100);
  assert.equal(result.blockHash, BLOCK_HASH);
  assert.equal(result.transactionIndex, 2);
  assert.equal(result.status, '0x1');
  assert.equal(result.vaultAddress, VAULT);
  assert.equal(result.tokenAddress, TUSD8_CONTRACT);
  assert.equal(result.invoiceId, INVOICE_ID);
  assert.equal(result.idempotencyKey, IDEMPOTENCY_KEY);
  assert.equal(result.payer, PAYER);
  assert.equal(result.payee, PAYEE);
  assert.equal(result.amountMicro, AMOUNT_MICRO);
  assert.equal(result.amountMicroUsd8, '125450000');
  assert.equal(result.formattedAmount, '125.450000');
  assert.equal(result.paidAt, PAID_AT);
  assert.equal(result.paidAtSeconds, PAID_AT.toString());
  assert.equal(result.receiptHash, expectedReceiptHash);
  assert.equal(result.matchedTransferLogIndex, 0);
  assert.equal(result.matchedVaultLogIndex, 1);
  assert.equal(result.explorerTxUrl, `https://explorer-test.qday.info/tx/${TX_HASH}`);
  assert.equal(result.explorerVaultUrl, `https://explorer-test.qday.info/address/${VAULT}`);
  assert.equal(result.explorerPayeeUrl, `https://explorer-test.qday.info/address/${PAYEE}`);
});

test('verifyVaultSettlementTx accepts numeric status 1, huge BigInt amounts above MAX_SAFE_INTEGER, and multi-log receipts', async () => {
  const hugeAmount = 9_007_199_254_740_993_000_001n;
  const receipt = {
    transactionHash: TX_HASH,
    status: 1,
    blockNumber: '0x10',
    logs: [
      {
        address: VAULT,
        topics: [keccak256('InvoiceCreated(bytes32,address,address,address,uint256,uint64,bytes32)'), INVOICE_ID],
        data: '0x',
        logIndex: '0x0',
      },
      makeTransferLog({ contractAddress: ALT_TOKEN, from: PAYER, to: PAYEE, amountMicro: hugeAmount, logIndex: '0x1' }),
      makeTransferLog({ from: PAYER, to: OTHER, amountMicro: 1_000_000n, logIndex: '0x2' }),
      makeTransferLog({ from: PAYER, to: PAYEE, amountMicro: hugeAmount, logIndex: '0x3' }),
      makeInvoicePaidLog({ amountMicro: hugeAmount, logIndex: '0x4' }),
    ],
  };
  const { fetchImpl } = makeRpcMock({ receipt });
  const result = await verifyVaultSettlementTx(TX_HASH, {
    vaultAddress: VAULT,
    expectedInvoiceId: INVOICE_ID,
    expectedPayee: PAYEE,
    expectedAmountMicro: hugeAmount.toString(),
    fetchImpl,
  });

  assert.equal(result.verified, true);
  assert.equal(result.payer, PAYER);
  assert.equal(result.amountMicro, hugeAmount);
  assert.equal(result.formattedAmount, '9007199254740993.000001');
  assert.equal(result.matchedTransferLogIndex, 3);
  assert.equal(result.matchedVaultLogIndex, 4);
});

test('verifyVaultSettlementTx rejects spoofed InvoicePaid emitted by wrong vault address', async () => {
  const { fetchImpl } = makeRpcMock({
    receipt: {
      transactionHash: TX_HASH,
      status: '0x1',
      logs: [
        makeTransferLog({ logIndex: '0x0' }),
        makeInvoicePaidLog({ vaultAddress: SPOOF_VAULT, logIndex: '0x1' }),
      ],
    },
  });
  await assert.rejects(
    verifyVaultSettlementTx(TX_HASH, {
      vaultAddress: VAULT,
      expectedInvoiceId: INVOICE_ID,
      expectedPayer: PAYER,
      expectedPayee: PAYEE,
      expectedAmountMicro: AMOUNT_MICRO,
      fetchImpl,
    }),
    err => err instanceof RpcVerificationError
      && err.code === 'VAULT_EVENT_NOT_FOUND'
      && err.details.vaultAddress === VAULT
      && err.details.observedVaultEmitters.includes(SPOOF_VAULT),
  );
});

test('verifyVaultSettlementTx rejects mismatched invoiceId, idempotencyKey, payer, payee, and InvoicePaid amount', async () => {
  const baseArgs = {
    vaultAddress: VAULT,
    expectedInvoiceId: INVOICE_ID,
    expectedIdempotencyKey: IDEMPOTENCY_KEY,
    expectedPayer: PAYER,
    expectedPayee: PAYEE,
    expectedAmountMicro: AMOUNT_MICRO,
  };

  const cases = [
    {
      label: 'invoiceId mismatch',
      logs: [makeTransferLog(), makeInvoicePaidLog({ invoiceId: OTHER_INVOICE_ID })],
      code: 'VAULT_INVOICE_ID_MISMATCH',
    },
    {
      label: 'idempotencyKey mismatch',
      logs: [makeTransferLog(), makeInvoicePaidLog({ idempotencyKey: OTHER_IDEMPOTENCY_KEY })],
      code: 'VAULT_IDEMPOTENCY_KEY_MISMATCH',
    },
    {
      label: 'payer mismatch',
      logs: [makeTransferLog({ from: OTHER }), makeInvoicePaidLog({ payer: OTHER })],
      code: 'VAULT_PARTICIPANT_MISMATCH',
    },
    {
      label: 'payee mismatch',
      logs: [makeTransferLog({ to: OTHER }), makeInvoicePaidLog({ payee: OTHER })],
      code: 'VAULT_PARTICIPANT_MISMATCH',
    },
    {
      label: 'InvoicePaid underpayment',
      logs: [makeTransferLog({ amountMicro: AMOUNT_MICRO - 1n }), makeInvoicePaidLog({ amountMicro: AMOUNT_MICRO - 1n })],
      code: 'VAULT_AMOUNT_MISMATCH',
    },
    {
      label: 'InvoicePaid overpayment',
      logs: [makeTransferLog({ amountMicro: AMOUNT_MICRO + 1n }), makeInvoicePaidLog({ amountMicro: AMOUNT_MICRO + 1n })],
      code: 'VAULT_AMOUNT_MISMATCH',
    },
  ];

  for (const { label, logs, code } of cases) {
    const { fetchImpl } = makeRpcMock({
      receipt: { transactionHash: TX_HASH, status: '0x1', logs },
    });
    await assert.rejects(
      verifyVaultSettlementTx(TX_HASH, { ...baseArgs, fetchImpl }),
      err => err instanceof RpcVerificationError && err.code === code,
      label,
    );
  }
});

test('verifyVaultSettlementTx rejects missing paired Transfer, wrong token emitter, mismatched Transfer recipient/sender, and mismatched Transfer amount', async () => {
  const baseArgs = {
    vaultAddress: VAULT,
    expectedInvoiceId: INVOICE_ID,
    expectedPayee: PAYEE,
    expectedAmountMicro: AMOUNT_MICRO,
  };

  const cases = [
    {
      label: 'missing Transfer log completely',
      logs: [makeInvoicePaidLog()],
      code: 'TOKEN_TRANSFER_NOT_FOUND',
    },
    {
      label: 'Transfer emitted by wrong token contract',
      logs: [makeTransferLog({ contractAddress: ALT_TOKEN }), makeInvoicePaidLog()],
      code: 'TOKEN_TRANSFER_NOT_FOUND',
    },
    {
      label: 'Transfer recipient mismatch',
      logs: [makeTransferLog({ to: OTHER }), makeInvoicePaidLog()],
      code: 'PAIRED_TRANSFER_PARTICIPANT_MISMATCH',
    },
    {
      label: 'Transfer sender mismatch against InvoicePaid payer even when expectedPayer omitted',
      logs: [makeTransferLog({ from: OTHER }), makeInvoicePaidLog({ payer: PAYER })],
      code: 'PAIRED_TRANSFER_PARTICIPANT_MISMATCH',
    },
    {
      label: 'Transfer underpayment vs InvoicePaid amount',
      logs: [makeTransferLog({ amountMicro: AMOUNT_MICRO - 1n }), makeInvoicePaidLog()],
      code: 'PAIRED_TRANSFER_AMOUNT_MISMATCH',
    },
    {
      label: 'Transfer overpayment vs InvoicePaid amount',
      logs: [makeTransferLog({ amountMicro: AMOUNT_MICRO + 1n }), makeInvoicePaidLog()],
      code: 'PAIRED_TRANSFER_AMOUNT_MISMATCH',
    },
  ];

  for (const { label, logs, code } of cases) {
    const { fetchImpl } = makeRpcMock({
      receipt: { transactionHash: TX_HASH, status: '0x1', logs },
    });
    await assert.rejects(
      verifyVaultSettlementTx(TX_HASH, { ...baseArgs, fetchImpl }),
      err => err instanceof RpcVerificationError && err.code === code,
      label,
    );
  }
});

test('verifyVaultSettlementTx rejects failed (0x0 / 0), invalid, pending, and hash-mismatched receipts', async () => {
  const baseArgs = {
    vaultAddress: VAULT,
    expectedInvoiceId: INVOICE_ID,
    expectedPayee: PAYEE,
    expectedAmountMicro: AMOUNT_MICRO,
  };
  const goodLogs = [makeTransferLog(), makeInvoicePaidLog()];

  await assert.rejects(
    verifyVaultSettlementTx(TX_HASH, { ...baseArgs, fetchImpl: makeRpcMock({ receipt: null }).fetchImpl }),
    err => err instanceof RpcVerificationError && err.code === 'TX_PENDING',
  );
  await assert.rejects(
    verifyVaultSettlementTx(TX_HASH, {
      ...baseArgs,
      fetchImpl: makeRpcMock({ receipt: { transactionHash: TX_HASH, status: '0x0', logs: goodLogs } }).fetchImpl,
    }),
    err => err instanceof RpcVerificationError && err.code === 'TX_REVERTED',
  );
  await assert.rejects(
    verifyVaultSettlementTx(TX_HASH, {
      ...baseArgs,
      fetchImpl: makeRpcMock({ receipt: { transactionHash: TX_HASH, status: 0, logs: goodLogs } }).fetchImpl,
    }),
    err => err instanceof RpcVerificationError && err.code === 'TX_REVERTED',
  );
  await assert.rejects(
    verifyVaultSettlementTx(TX_HASH, {
      ...baseArgs,
      fetchImpl: makeRpcMock({ receipt: { transactionHash: TX_HASH, status: '0x2', logs: goodLogs } }).fetchImpl,
    }),
    err => err instanceof RpcVerificationError && err.code === 'INVALID_RECEIPT_STATUS',
  );
  await assert.rejects(
    verifyVaultSettlementTx(TX_HASH, {
      ...baseArgs,
      fetchImpl: makeRpcMock({ receipt: { transactionHash: '0x' + 'ef'.repeat(32), status: '0x1', logs: goodLogs } }).fetchImpl,
    }),
    err => err instanceof RpcVerificationError && err.code === 'RECEIPT_TX_HASH_MISMATCH',
  );
});

test('parseInvoicePaidLogs and verifyVaultSettlementReceipt reject malformed logs, duplicates, and non-BigInt options', () => {
  assert.throws(() => parseInvoicePaidLogs(null, { vaultAddress: VAULT }), TypeError);
  assert.throws(() => parseInvoicePaidLogs({ logs: [] }, { vaultAddress: ZERO_ADDRESS }), TypeError);
  assert.throws(() => parseInvoicePaidLogs({ logs: [] }, { vaultAddress: VAULT, expectedInvoiceId: '0x1234' }), TypeError);
  assert.throws(
    () => parseInvoicePaidLogs({ logs: [] }, { vaultAddress: VAULT, expectedIdempotencyKey: '0x' + '0'.repeat(64) }),
    TypeError,
  );
  assert.throws(
    () => verifyVaultSettlementReceipt(
      { status: '0x1', logs: [makeTransferLog(), makeInvoicePaidLog()] },
      { vaultAddress: VAULT, expectedInvoiceId: INVOICE_ID, expectedPayee: PAYEE, expectedAmountMicro: 125.45 },
    ),
    TypeError,
  );
  assert.throws(
    () => verifyVaultSettlementReceipt(
      { status: '0x1', logs: [makeTransferLog(), makeInvoicePaidLog()] },
      {
        vaultAddress: VAULT,
        expectedInvoiceId: INVOICE_ID,
        expectedPayee: PAYEE,
        expectedAmountMicro: AMOUNT_MICRO,
        tokenAddress: TUSD8_CONTRACT,
        contractAddress: ALT_TOKEN,
      },
    ),
    TypeError,
  );

  const malformedLogs = [
    {
      address: VAULT,
      topics: [INVOICE_PAID_EVENT_TOPIC, INVOICE_ID, IDEMPOTENCY_KEY],
      data: '0x' + abiWordAddress(PAYEE) + abiWordUint256(AMOUNT_MICRO) + abiWordUint256(PAID_AT),
    },
    {
      address: VAULT,
      topics: [INVOICE_PAID_EVENT_TOPIC, INVOICE_ID, '0x' + '0'.repeat(64), topicAddress(PAYER)],
      data: '0x' + abiWordAddress(PAYEE) + abiWordUint256(AMOUNT_MICRO) + abiWordUint256(PAID_AT),
    },
    {
      address: VAULT,
      topics: [INVOICE_PAID_EVENT_TOPIC, INVOICE_ID, IDEMPOTENCY_KEY, '0x' + '1'.repeat(24) + PAYER.slice(2)],
      data: '0x' + abiWordAddress(PAYEE) + abiWordUint256(AMOUNT_MICRO) + abiWordUint256(PAID_AT),
    },
    {
      address: VAULT,
      topics: [INVOICE_PAID_EVENT_TOPIC, INVOICE_ID, IDEMPOTENCY_KEY, topicAddress(PAYER)],
      data: '0x' + abiWordAddress(PAYEE) + abiWordUint256(AMOUNT_MICRO),
    },
    {
      address: VAULT,
      topics: [INVOICE_PAID_EVENT_TOPIC, INVOICE_ID, IDEMPOTENCY_KEY, topicAddress(PAYER)],
      data: '0x' + abiWordAddress(ZERO_ADDRESS) + abiWordUint256(AMOUNT_MICRO) + abiWordUint256(PAID_AT),
    },
    {
      address: VAULT,
      topics: [INVOICE_PAID_EVENT_TOPIC, INVOICE_ID, IDEMPOTENCY_KEY, topicAddress(PAYER)],
      data: '0x' + abiWordAddress(PAYEE) + abiWordUint256(0n) + abiWordUint256(PAID_AT),
    },
  ];
  for (const badLog of malformedLogs) {
    assert.throws(
      () => parseInvoicePaidLogs({ logs: [badLog] }, { vaultAddress: VAULT }),
      err => err instanceof RpcVerificationError && err.code === 'MALFORMED_INVOICE_PAID_LOG',
    );
  }

  assert.throws(
    () => verifyVaultSettlementReceipt(
      { status: '0x1', logs: [makeTransferLog(), makeInvoicePaidLog({ logIndex: '0x1' }), makeInvoicePaidLog({ logIndex: '0x2' })] },
      { vaultAddress: VAULT, expectedInvoiceId: INVOICE_ID, expectedPayee: PAYEE, expectedAmountMicro: AMOUNT_MICRO },
    ),
    err => err instanceof RpcVerificationError && err.code === 'DUPLICATE_VAULT_EVENT',
  );

  const offlineResult = verifyVaultSettlementReceipt(
    { status: 1, logs: [makeTransferLog(), makeInvoicePaidLog()] },
    { vaultAddress: VAULT, expectedInvoiceId: INVOICE_ID, expectedPayee: PAYEE, expectedAmountMicro: AMOUNT_MICRO },
  );
  assert.equal(offlineResult.verified, true);
  assert.equal(offlineResult.txHash, null);
  assert.equal(offlineResult.explorerTxUrl, null);
  assert.equal(offlineResult.explorerVaultUrl, `https://explorer-test.qday.info/address/${VAULT}`);
});

test('verifyVaultSettlementTx rejects conflicting duplicate InvoicePaid logs for the same invoiceId before attribute filtering', async () => {
  const conflictVariants = [
    { label: 'conflicting idempotencyKey', second: { idempotencyKey: OTHER_IDEMPOTENCY_KEY, logIndex: '0x2' } },
    { label: 'conflicting payer', second: { payer: OTHER, logIndex: '0x2' } },
    { label: 'conflicting payee', second: { payee: OTHER, logIndex: '0x2' } },
    { label: 'conflicting amountMicro', second: { amountMicro: AMOUNT_MICRO + 1n, logIndex: '0x2' } },
  ];

  for (const { label, second } of conflictVariants) {
    const { fetchImpl } = makeRpcMock({
      receipt: {
        transactionHash: TX_HASH,
        status: '0x1',
        logs: [
          makeTransferLog({ logIndex: '0x0' }),
          makeInvoicePaidLog({ logIndex: '0x1' }),
          makeInvoicePaidLog(second),
        ],
      },
    });
    await assert.rejects(
      verifyVaultSettlementTx(TX_HASH, {
        vaultAddress: VAULT,
        expectedInvoiceId: INVOICE_ID,
        expectedIdempotencyKey: IDEMPOTENCY_KEY,
        expectedPayer: PAYER,
        expectedPayee: PAYEE,
        expectedAmountMicro: AMOUNT_MICRO,
        fetchImpl,
      }),
      err => err instanceof RpcVerificationError
        && err.code === 'DUPLICATE_VAULT_EVENT'
        && err.details.matchCount === 2,
      label,
    );
  }
});

test('verifyVaultSettlementTx enforces strict 1-to-1 Transfer -> InvoicePaid ordering and batch disambiguation', async () => {
  // (a) Batch tx settling two invoices with identical (payer, payee, amount) from the same Vault
  const batchReceipt = {
    transactionHash: TX_HASH,
    status: '0x1',
    blockNumber: '0x70',
    logs: [
      makeTransferLog({ from: PAYER, to: PAYEE, amountMicro: AMOUNT_MICRO, logIndex: '0x0' }),
      makeInvoicePaidLog({
        invoiceId: INVOICE_ID,
        idempotencyKey: IDEMPOTENCY_KEY,
        payer: PAYER,
        payee: PAYEE,
        amountMicro: AMOUNT_MICRO,
        logIndex: '0x1',
      }),
      makeTransferLog({ from: PAYER, to: PAYEE, amountMicro: AMOUNT_MICRO, logIndex: '0x2' }),
      makeInvoicePaidLog({
        invoiceId: OTHER_INVOICE_ID,
        idempotencyKey: OTHER_IDEMPOTENCY_KEY,
        payer: PAYER,
        payee: PAYEE,
        amountMicro: AMOUNT_MICRO,
        logIndex: '0x3',
      }),
    ],
  };

  const firstResult = await verifyVaultSettlementTx(TX_HASH, {
    vaultAddress: VAULT,
    expectedInvoiceId: INVOICE_ID,
    expectedIdempotencyKey: IDEMPOTENCY_KEY,
    expectedPayer: PAYER,
    expectedPayee: PAYEE,
    expectedAmountMicro: AMOUNT_MICRO,
    fetchImpl: makeRpcMock({ receipt: batchReceipt }).fetchImpl,
  });
  assert.equal(firstResult.matchedTransferLogIndex, 0);
  assert.equal(firstResult.matchedVaultLogIndex, 1);

  const secondResult = await verifyVaultSettlementTx(TX_HASH, {
    vaultAddress: VAULT,
    expectedInvoiceId: OTHER_INVOICE_ID,
    expectedIdempotencyKey: OTHER_IDEMPOTENCY_KEY,
    expectedPayer: PAYER,
    expectedPayee: PAYEE,
    expectedAmountMicro: AMOUNT_MICRO,
    fetchImpl: makeRpcMock({ receipt: batchReceipt }).fetchImpl,
  });
  assert.equal(secondResult.matchedTransferLogIndex, 2);
  assert.equal(secondResult.matchedVaultLogIndex, 3);

  // Batch tx missing the second Transfer must reject invoice #2 instead of reusing Transfer #1
  const missingSecondTransferReceipt = {
    transactionHash: TX_HASH,
    status: '0x1',
    logs: [
      makeTransferLog({ from: PAYER, to: PAYEE, amountMicro: AMOUNT_MICRO, logIndex: '0x0' }),
      makeInvoicePaidLog({ invoiceId: INVOICE_ID, idempotencyKey: IDEMPOTENCY_KEY, logIndex: '0x1' }),
      makeInvoicePaidLog({ invoiceId: OTHER_INVOICE_ID, idempotencyKey: OTHER_IDEMPOTENCY_KEY, logIndex: '0x2' }),
    ],
  };
  await assert.rejects(
    verifyVaultSettlementTx(TX_HASH, {
      vaultAddress: VAULT,
      expectedInvoiceId: OTHER_INVOICE_ID,
      expectedIdempotencyKey: OTHER_IDEMPOTENCY_KEY,
      expectedPayer: PAYER,
      expectedPayee: PAYEE,
      expectedAmountMicro: AMOUNT_MICRO,
      fetchImpl: makeRpcMock({ receipt: missingSecondTransferReceipt }).fetchImpl,
    }),
    err => err instanceof RpcVerificationError && err.code === 'PAIRED_TRANSFER_ORDER_MISMATCH',
  );

  // (b) Sole matching Transfer occurring AFTER InvoicePaid (logIndex > paidLogIndex) must reject
  const postEventTransferReceipt = {
    transactionHash: TX_HASH,
    status: '0x1',
    logs: [
      makeInvoicePaidLog({ invoiceId: INVOICE_ID, idempotencyKey: IDEMPOTENCY_KEY, logIndex: '0x0' }),
      makeTransferLog({ from: PAYER, to: PAYEE, amountMicro: AMOUNT_MICRO, logIndex: '0x1' }),
    ],
  };
  await assert.rejects(
    verifyVaultSettlementTx(TX_HASH, {
      vaultAddress: VAULT,
      expectedInvoiceId: INVOICE_ID,
      expectedIdempotencyKey: IDEMPOTENCY_KEY,
      expectedPayer: PAYER,
      expectedPayee: PAYEE,
      expectedAmountMicro: AMOUNT_MICRO,
      fetchImpl: makeRpcMock({ receipt: postEventTransferReceipt }).fetchImpl,
    }),
    err => err instanceof RpcVerificationError && err.code === 'PAIRED_TRANSFER_ORDER_MISMATCH',
  );

  // Ambiguous >1 matching Transfers inside a single invoice's window must reject
  const ambiguousTransfersReceipt = {
    transactionHash: TX_HASH,
    status: '0x1',
    logs: [
      makeTransferLog({ from: PAYER, to: PAYEE, amountMicro: AMOUNT_MICRO, logIndex: '0x0' }),
      makeTransferLog({ from: PAYER, to: PAYEE, amountMicro: AMOUNT_MICRO, logIndex: '0x1' }),
      makeInvoicePaidLog({ invoiceId: INVOICE_ID, idempotencyKey: IDEMPOTENCY_KEY, logIndex: '0x2' }),
    ],
  };
  await assert.rejects(
    verifyVaultSettlementTx(TX_HASH, {
      vaultAddress: VAULT,
      expectedInvoiceId: INVOICE_ID,
      expectedIdempotencyKey: IDEMPOTENCY_KEY,
      expectedPayer: PAYER,
      expectedPayee: PAYEE,
      expectedAmountMicro: AMOUNT_MICRO,
      fetchImpl: makeRpcMock({ receipt: ambiguousTransfersReceipt }).fetchImpl,
    }),
    err => err instanceof RpcVerificationError && err.code === 'AMBIGUOUS_PAIRED_TRANSFER',
  );
});
