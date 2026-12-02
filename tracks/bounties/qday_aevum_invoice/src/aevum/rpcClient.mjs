import { checksumAddress, keccak256, MAX_UINT256, ZERO_ADDRESS } from '../chain/aevumAdapter.mjs';
import { formatUsd8 } from '../core/invoiceEngine.mjs';
import {
  buildExplorerAddressUrl,
  buildExplorerTxUrl,
  CHAIN_ID,
  CHAIN_ID_HEX,
  DEFAULT_EXPLORER_URL,
  DEFAULT_RPC_URL,
  normalizePublicHttpsBaseUrl,
  normalizeTxHash,
  TUSD8_CONTRACT,
} from './testnetConfig.mjs';

export const TRANSFER_EVENT_SIGNATURE = 'Transfer(address,address,uint256)';
export const TRANSFER_EVENT_TOPIC = keccak256(TRANSFER_EVENT_SIGNATURE);
export const INVOICE_PAID_EVENT_SIGNATURE = 'InvoicePaid(bytes32,bytes32,address,address,uint256,uint256)';
export const INVOICE_PAID_EVENT_TOPIC = keccak256(INVOICE_PAID_EVENT_SIGNATURE);
export const READ_ONLY_RPC_METHODS = Object.freeze(['eth_chainId', 'eth_getTransactionReceipt']);

const ALLOWED_METHODS = new Set(READ_ONLY_RPC_METHODS);
const HEX_QUANTITY_RE = /^0x[0-9a-fA-F]+$/;
const WORD_HEX_RE = /^0x[0-9a-fA-F]{64}$/;
const INVOICE_PAID_DATA_RE = /^0x[0-9a-fA-F]{192}$/;
const TOPIC_ADDRESS_PADDING = '0'.repeat(24);
const ZERO_BYTES32 = '0x' + '0'.repeat(64);
const UNSIGNED_INT_RE = /^[0-9]+$/;
const LOG_RECEIPT_POSITION = new WeakMap();

export class RpcVerificationError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'RpcVerificationError';
    this.code = code;
    this.details = details;
  }
}

function parseHexQuantity(value, fieldName = 'hex quantity') {
  if (typeof value !== 'string' || !HEX_QUANTITY_RE.test(value)) {
    throw new RpcVerificationError('INVALID_RPC_RESPONSE', `Expected ${fieldName} to be a 0x-prefixed hex quantity.`);
  }
  return BigInt(value);
}

function parseNonZeroAddress(value, label) {
  const checked = checksumAddress(value);
  if (checked === ZERO_ADDRESS) {
    throw new TypeError(`${label} must be a nonzero 20-byte Ethereum address.`);
  }
  return checked;
}

function parseMicroAmount(value, label, { allowZero = false } = {}) {
  let amount;
  if (typeof value === 'bigint') {
    amount = value;
  } else if (typeof value === 'string' && UNSIGNED_INT_RE.test(value)) {
    amount = BigInt(value);
  } else {
    throw new TypeError(`${label} must be a BigInt or unsigned integer string in 6-decimal micro-units.`);
  }
  if (amount < 0n || (!allowZero && amount === 0n)) {
    throw new TypeError(`${label} must be ${allowZero ? 'nonnegative' : 'positive'}.`);
  }
  if (amount > MAX_UINT256) {
    throw new TypeError(`${label} must fit within uint256.`);
  }
  return amount;
}

function parseBytes32(value, label, { allowZero = true } = {}) {
  if (typeof value !== 'string' || !WORD_HEX_RE.test(value)) {
    throw new TypeError(`${label} must be a 32-byte 0x-prefixed hex value.`);
  }
  const normalized = value.toLowerCase();
  if (!allowZero && normalized === ZERO_BYTES32) {
    throw new TypeError(`${label} must be a nonzero 32-byte hex value.`);
  }
  return normalized;
}

function decodeWordAddress(word, fieldName, errorCode = 'MALFORMED_TRANSFER_LOG') {
  if (typeof word !== 'string' || !WORD_HEX_RE.test(word) || word.slice(2, 26) !== TOPIC_ADDRESS_PADDING) {
    throw new RpcVerificationError(errorCode, `Malformed indexed address in ${fieldName}.`);
  }
  return checksumAddress(`0x${word.slice(26)}`);
}

function decodeTopicAddress(topic, fieldName) {
  return decodeWordAddress(topic, `Transfer ${fieldName}`, 'MALFORMED_TRANSFER_LOG');
}

function decodeLogIndex(rawIndex, errorCode = 'MALFORMED_TRANSFER_LOG') {
  if (rawIndex == null) return null;
  if (typeof rawIndex === 'number' && Number.isInteger(rawIndex) && rawIndex >= 0) {
    return rawIndex;
  }
  const value = parseHexQuantity(rawIndex, 'logIndex');
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RpcVerificationError(errorCode, 'logIndex exceeds MAX_SAFE_INTEGER.');
  }
  return Number(value);
}

function parseReceiptStatus(rawStatus, txHash, explorerTxUrl) {
  let statusValue;
  if (typeof rawStatus === 'number' && Number.isInteger(rawStatus) && rawStatus >= 0) {
    statusValue = BigInt(rawStatus);
  } else {
    statusValue = parseHexQuantity(rawStatus, 'receipt.status');
  }
  if (statusValue === 0n) {
    throw new RpcVerificationError('TX_REVERTED', `Transaction ${txHash ?? 'unknown'} reverted on-chain.`, {
      txHash: txHash ?? null,
      status: rawStatus,
      ...(explorerTxUrl ? { explorerTxUrl } : {}),
    });
  }
  if (statusValue !== 1n) {
    throw new RpcVerificationError('INVALID_RECEIPT_STATUS', `Unexpected receipt status ${rawStatus}.`, {
      txHash: txHash ?? null,
      status: rawStatus,
    });
  }
  return '0x1';
}

function computeVaultReceiptHash({ chainId = CHAIN_ID, vaultAddress, invoiceId, idempotencyKey, payer, payee, amountMicro, paidAt }) {
  const packedHex = BigInt(chainId).toString(16).padStart(64, '0')
    + vaultAddress.slice(2).toLowerCase()
    + invoiceId.slice(2).toLowerCase()
    + idempotencyKey.slice(2).toLowerCase()
    + payer.slice(2).toLowerCase()
    + payee.slice(2).toLowerCase()
    + amountMicro.toString(16).padStart(64, '0')
    + paidAt.toString(16).padStart(64, '0');
  const packedBytes = Uint8Array.from(packedHex.match(/../g), byte => Number.parseInt(byte, 16));
  return keccak256(packedBytes);
}

async function rpcCall(method, params = [], { fetchImpl = globalThis.fetch, rpcUrl = DEFAULT_RPC_URL, id = 1, timeoutMs = 15_000 } = {}) {
  if (!ALLOWED_METHODS.has(method)) {
    throw new RpcVerificationError('FORBIDDEN_RPC_METHOD', `Method ${method} is not permitted in read-only mode.`);
  }
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('A fetch implementation function is required for JSON-RPC calls.');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
    throw new TypeError('timeoutMs must be a positive integer.');
  }
  const endpoint = normalizePublicHttpsBaseUrl(rpcUrl, 'RPC URL');
  const signal = typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined;
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    signal,
  });

  if (!response || !response.ok) {
    throw new RpcVerificationError(
      'RPC_HTTP_ERROR',
      `JSON-RPC endpoint returned HTTP ${response?.status ?? 'unknown'}.`,
      { status: response?.status ?? null, method },
    );
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new RpcVerificationError('INVALID_RPC_RESPONSE', 'JSON-RPC endpoint returned invalid JSON.', { method });
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new RpcVerificationError('INVALID_RPC_RESPONSE', 'JSON-RPC response must be an object.', { method });
  }
  if (payload.error != null) {
    const message = typeof payload.error.message === 'string' ? payload.error.message : 'JSON-RPC returned an error.';
    throw new RpcVerificationError('RPC_ERROR', message, { method, rpcError: payload.error });
  }
  if (!('result' in payload)) {
    throw new RpcVerificationError('INVALID_RPC_RESPONSE', 'JSON-RPC response is missing result.', { method });
  }
  return payload.result;
}

export async function getChainId({ fetchImpl, rpcUrl = DEFAULT_RPC_URL, timeoutMs } = {}) {
  const rawChainId = await rpcCall('eth_chainId', [], { fetchImpl, rpcUrl, timeoutMs });
  const parsed = parseHexQuantity(rawChainId, 'eth_chainId');
  if (parsed > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RpcVerificationError('INVALID_RPC_RESPONSE', 'Chain ID exceeds MAX_SAFE_INTEGER.');
  }
  return Number(parsed);
}

export async function assertAevumChainId({ fetchImpl, rpcUrl = DEFAULT_RPC_URL, timeoutMs } = {}) {
  const chainId = await getChainId({ fetchImpl, rpcUrl, timeoutMs });
  if (chainId !== CHAIN_ID) {
    throw new RpcVerificationError(
      'CHAIN_ID_MISMATCH',
      `Expected QDay Aevum chainId ${CHAIN_ID} (${CHAIN_ID_HEX}), got ${chainId} (0x${chainId.toString(16)}).`,
      { expectedChainId: CHAIN_ID, expectedChainIdHex: CHAIN_ID_HEX, actualChainId: chainId },
    );
  }
  return Object.freeze({ chainId: CHAIN_ID, chainIdHex: CHAIN_ID_HEX });
}

export async function getTransactionReceipt(txHash, { fetchImpl, rpcUrl = DEFAULT_RPC_URL, timeoutMs } = {}) {
  const normalizedHash = normalizeTxHash(txHash);
  const receipt = await rpcCall('eth_getTransactionReceipt', [normalizedHash], { fetchImpl, rpcUrl, timeoutMs });
  if (receipt === null) {
    return null;
  }
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    throw new RpcVerificationError('INVALID_RPC_RESPONSE', 'Transaction receipt must be an object or null.');
  }
  if (receipt.transactionHash == null || (typeof receipt.transactionHash === 'string' && !receipt.transactionHash.trim())) {
    throw new RpcVerificationError(
      'RECEIPT_TX_HASH_MISSING',
      `Transaction receipt for ${normalizedHash} is missing transactionHash.`,
      { expectedTxHash: normalizedHash },
    );
  }
  let receiptTxHash;
  try {
    receiptTxHash = normalizeTxHash(receipt.transactionHash);
  } catch {
    throw new RpcVerificationError(
      'INVALID_RPC_RESPONSE',
      'Transaction receipt transactionHash must be a 32-byte 0x-prefixed hex hash.',
      { expectedTxHash: normalizedHash, rawTransactionHash: receipt.transactionHash },
    );
  }
  if (receiptTxHash !== normalizedHash) {
    throw new RpcVerificationError(
      'RECEIPT_TX_HASH_MISMATCH',
      `Transaction receipt transactionHash ${receiptTxHash} does not match requested ${normalizedHash}.`,
      { expectedTxHash: normalizedHash, actualTxHash: receiptTxHash },
    );
  }
  return receipt;
}

export function parseTusd8TransferLogs(
  receipt,
  { contractAddress = TUSD8_CONTRACT, expectedTo, expectedPayer, expectedMinAmountMicro } = {},
) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) || !Array.isArray(receipt.logs)) {
    throw new TypeError('Expected a transaction receipt containing a logs array.');
  }
  const normalizedContract = parseNonZeroAddress(contractAddress, 'contractAddress');
  const contractLower = normalizedContract.toLowerCase();
  const normalizedTo = expectedTo != null ? parseNonZeroAddress(expectedTo, 'expectedTo') : null;
  const normalizedPayer = expectedPayer != null ? parseNonZeroAddress(expectedPayer, 'expectedPayer') : null;
  const minAmountMicro = expectedMinAmountMicro != null
    ? parseMicroAmount(expectedMinAmountMicro, 'expectedMinAmountMicro', { allowZero: true })
    : null;

  const transfers = [];
  for (let receiptIndex = 0; receiptIndex < receipt.logs.length; receiptIndex += 1) {
    const log = receipt.logs[receiptIndex];
    if (!log || typeof log !== 'object' || typeof log.address !== 'string') continue;
    if (log.address.toLowerCase() !== contractLower) continue;
    if (!Array.isArray(log.topics) || log.topics.length !== 3) continue;
    if (typeof log.topics[0] !== 'string' || log.topics[0].toLowerCase() !== TRANSFER_EVENT_TOPIC) continue;

    const from = decodeTopicAddress(log.topics[1], 'topics[1]');
    const to = decodeTopicAddress(log.topics[2], 'topics[2]');
    if (typeof log.data !== 'string' || !WORD_HEX_RE.test(log.data)) {
      throw new RpcVerificationError('MALFORMED_TRANSFER_LOG', 'Transfer log data must be a 32-byte uint256 word.');
    }
    const amountMicro = BigInt(log.data);
    const entry = Object.freeze({
      logIndex: decodeLogIndex(log.logIndex),
      contractAddress: normalizedContract,
      from,
      to,
      amountMicro,
      amountMicroUsd8: amountMicro.toString(),
      formattedAmount: formatUsd8(amountMicro),
    });
    LOG_RECEIPT_POSITION.set(entry, receiptIndex);
    transfers.push(entry);
  }

  const recipientMatches = transfers.filter(entry => {
    if (normalizedTo && entry.to !== normalizedTo) return false;
    if (normalizedPayer && entry.from !== normalizedPayer) return false;
    return true;
  });

  const matchedTransfers = minAmountMicro === null
    ? recipientMatches
    : recipientMatches.filter(entry => entry.amountMicro >= minAmountMicro);

  const totalMatchedMicro = matchedTransfers.reduce((acc, entry) => acc + entry.amountMicro, 0n);

  return Object.freeze({
    contractAddress: normalizedContract,
    transferTopic: TRANSFER_EVENT_TOPIC,
    transfers: Object.freeze(transfers),
    recipientMatches: Object.freeze(recipientMatches),
    matchedTransfers: Object.freeze(matchedTransfers),
    totalMatchedMicro,
  });
}

export async function verifyInvoiceSettlementTx(
  txHash,
  {
    expectedPayee,
    expectedAmountMicro,
    expectedPayer,
    contractAddress = TUSD8_CONTRACT,
    fetchImpl,
    rpcUrl = DEFAULT_RPC_URL,
    explorerUrl = DEFAULT_EXPLORER_URL,
    timeoutMs,
  } = {},
) {
  const normalizedHash = normalizeTxHash(txHash);
  const payee = parseNonZeroAddress(expectedPayee, 'expectedPayee');
  const amountMicro = parseMicroAmount(expectedAmountMicro, 'expectedAmountMicro');
  const payer = expectedPayer != null ? parseNonZeroAddress(expectedPayer, 'expectedPayer') : null;
  const normalizedContract = parseNonZeroAddress(contractAddress, 'contractAddress');
  const explorerTxUrl = buildExplorerTxUrl(normalizedHash, explorerUrl);
  const explorerPayeeUrl = buildExplorerAddressUrl(payee, explorerUrl);

  await assertAevumChainId({ fetchImpl, rpcUrl, timeoutMs });
  const receipt = await getTransactionReceipt(normalizedHash, { fetchImpl, rpcUrl, timeoutMs });
  if (receipt === null) {
    throw new RpcVerificationError('TX_PENDING', `Transaction ${normalizedHash} is still pending.`, {
      txHash: normalizedHash,
      explorerTxUrl,
    });
  }
  const verifiedTxHash = normalizeTxHash(receipt.transactionHash);
  if (verifiedTxHash !== normalizedHash) {
    throw new RpcVerificationError(
      'RECEIPT_TX_HASH_MISMATCH',
      `Transaction receipt transactionHash ${verifiedTxHash} does not match requested ${normalizedHash}.`,
      { expectedTxHash: normalizedHash, actualTxHash: verifiedTxHash },
    );
  }

  parseReceiptStatus(receipt.status, verifiedTxHash, explorerTxUrl);

  const parsed = parseTusd8TransferLogs(receipt, {
    contractAddress: normalizedContract,
    expectedTo: payee,
    expectedPayer: payer,
    expectedMinAmountMicro: amountMicro,
  });

  if (parsed.transfers.length === 0) {
    throw new RpcVerificationError(
      'TOKEN_TRANSFER_NOT_FOUND',
      `No tUSD8 Transfer logs found for token contract ${normalizedContract}.`,
      { contractAddress: normalizedContract, txHash: normalizedHash },
    );
  }
  if (parsed.recipientMatches.length === 0) {
    throw new RpcVerificationError(
      'TRANSFER_PARTICIPANT_MISMATCH',
      `No tUSD8 Transfer matched expected payee ${payee}${payer ? ` from ${payer}` : ''}.`,
      { expectedPayee: payee, expectedPayer: payer, txHash: normalizedHash },
    );
  }
  if (parsed.matchedTransfers.length === 0) {
    const observedMax = parsed.recipientMatches.reduce(
      (max, entry) => (entry.amountMicro > max ? entry.amountMicro : max),
      0n,
    );
    throw new RpcVerificationError(
      'UNDERPAYMENT',
      `Transferred tUSD8 ${observedMax} micro-units is below expected ${amountMicro} micro-units.`,
      {
        expectedAmountMicro: amountMicro.toString(),
        observedMaxAmountMicro: observedMax.toString(),
        txHash: normalizedHash,
      },
    );
  }

  const matched = parsed.matchedTransfers[0];
  const blockNumber = receipt.blockNumber != null ? Number(parseHexQuantity(receipt.blockNumber, 'blockNumber')) : null;
  const transactionIndex = receipt.transactionIndex != null
    ? Number(parseHexQuantity(receipt.transactionIndex, 'transactionIndex'))
    : null;

  return Object.freeze({
    verified: true,
    chainId: CHAIN_ID,
    chainIdHex: CHAIN_ID_HEX,
    txHash: verifiedTxHash,
    blockNumber,
    blockHash: typeof receipt.blockHash === 'string' ? receipt.blockHash : null,
    transactionIndex,
    status: '0x1',
    contractAddress: normalizedContract,
    payee,
    payer: matched.from,
    amountMicro: matched.amountMicro,
    amountMicroUsd8: matched.amountMicroUsd8,
    formattedAmount: matched.formattedAmount,
    matchedLogIndex: matched.logIndex,
    matchedTransfer: matched,
    transfers: parsed.transfers,
    explorerTxUrl,
    explorerPayeeUrl,
  });
}

function resolveTokenAddress({ tokenAddress, contractAddress }) {
  if (tokenAddress != null && contractAddress != null) {
    const normalizedToken = parseNonZeroAddress(tokenAddress, 'tokenAddress');
    const normalizedContract = parseNonZeroAddress(contractAddress, 'contractAddress');
    if (normalizedToken !== normalizedContract) {
      throw new TypeError('tokenAddress and contractAddress must match when both are provided.');
    }
    return normalizedToken;
  }
  return parseNonZeroAddress(tokenAddress ?? contractAddress ?? TUSD8_CONTRACT, 'tokenAddress');
}

function parseVaultVerificationOptions({
  vaultAddress,
  expectedInvoiceId,
  expectedIdempotencyKey,
  expectedPayee,
  expectedAmountMicro,
  expectedPayer,
  tokenAddress,
  contractAddress,
  explorerUrl = DEFAULT_EXPLORER_URL,
}) {
  return {
    vault: parseNonZeroAddress(vaultAddress, 'vaultAddress'),
    token: resolveTokenAddress({ tokenAddress, contractAddress }),
    invoiceId: parseBytes32(expectedInvoiceId, 'expectedInvoiceId'),
    idempotencyKey: expectedIdempotencyKey != null
      ? parseBytes32(expectedIdempotencyKey, 'expectedIdempotencyKey', { allowZero: false })
      : null,
    payee: parseNonZeroAddress(expectedPayee, 'expectedPayee'),
    payer: expectedPayer != null ? parseNonZeroAddress(expectedPayer, 'expectedPayer') : null,
    amountMicro: parseMicroAmount(expectedAmountMicro, 'expectedAmountMicro'),
    explorerBase: normalizePublicHttpsBaseUrl(explorerUrl, 'Explorer URL'),
  };
}

export function parseInvoicePaidLogs(
  receipt,
  {
    vaultAddress,
    expectedInvoiceId,
    expectedIdempotencyKey,
    expectedPayer,
    expectedPayee,
    expectedAmountMicro,
  } = {},
) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) || !Array.isArray(receipt.logs)) {
    throw new TypeError('Expected a transaction receipt containing a logs array.');
  }
  const normalizedVault = parseNonZeroAddress(vaultAddress, 'vaultAddress');
  const vaultLower = normalizedVault.toLowerCase();
  const invoiceIdFilter = expectedInvoiceId != null ? parseBytes32(expectedInvoiceId, 'expectedInvoiceId') : null;
  const keyFilter = expectedIdempotencyKey != null
    ? parseBytes32(expectedIdempotencyKey, 'expectedIdempotencyKey', { allowZero: false })
    : null;
  const payerFilter = expectedPayer != null ? parseNonZeroAddress(expectedPayer, 'expectedPayer') : null;
  const payeeFilter = expectedPayee != null ? parseNonZeroAddress(expectedPayee, 'expectedPayee') : null;
  const amountFilter = expectedAmountMicro != null ? parseMicroAmount(expectedAmountMicro, 'expectedAmountMicro') : null;

  const events = [];
  const otherEmitterAddresses = new Set();

  for (let receiptIndex = 0; receiptIndex < receipt.logs.length; receiptIndex += 1) {
    const log = receipt.logs[receiptIndex];
    if (!log || typeof log !== 'object' || typeof log.address !== 'string') continue;
    const topic0 = Array.isArray(log.topics) && typeof log.topics[0] === 'string' ? log.topics[0].toLowerCase() : null;
    if (log.address.toLowerCase() !== vaultLower) {
      if (topic0 === INVOICE_PAID_EVENT_TOPIC) {
        try {
          otherEmitterAddresses.add(checksumAddress(log.address));
        } catch {
          otherEmitterAddresses.add(log.address.toLowerCase());
        }
      }
      continue;
    }
    if (topic0 !== INVOICE_PAID_EVENT_TOPIC) continue;
    if (log.topics.length !== 4) {
      throw new RpcVerificationError(
        'MALFORMED_INVOICE_PAID_LOG',
        'InvoicePaid log must contain 4 topics (topic0, invoiceId, idempotencyKey, payer).',
      );
    }
    if (typeof log.topics[1] !== 'string' || !WORD_HEX_RE.test(log.topics[1])) {
      throw new RpcVerificationError('MALFORMED_INVOICE_PAID_LOG', 'Malformed indexed invoiceId in InvoicePaid topics[1].');
    }
    if (typeof log.topics[2] !== 'string' || !WORD_HEX_RE.test(log.topics[2])) {
      throw new RpcVerificationError('MALFORMED_INVOICE_PAID_LOG', 'Malformed indexed idempotencyKey in InvoicePaid topics[2].');
    }
    const invoiceId = log.topics[1].toLowerCase();
    const idempotencyKey = log.topics[2].toLowerCase();
    if (idempotencyKey === ZERO_BYTES32) {
      throw new RpcVerificationError('MALFORMED_INVOICE_PAID_LOG', 'InvoicePaid idempotencyKey must be nonzero.');
    }
    const payer = decodeWordAddress(log.topics[3], 'InvoicePaid topics[3]', 'MALFORMED_INVOICE_PAID_LOG');
    if (payer === ZERO_ADDRESS) {
      throw new RpcVerificationError('MALFORMED_INVOICE_PAID_LOG', 'InvoicePaid payer must be nonzero.');
    }
    if (typeof log.data !== 'string' || !INVOICE_PAID_DATA_RE.test(log.data)) {
      throw new RpcVerificationError(
        'MALFORMED_INVOICE_PAID_LOG',
        'InvoicePaid log data must contain three 32-byte ABI words (payee, amountMicroUsd8, paidAt).',
      );
    }
    const payee = decodeWordAddress(`0x${log.data.slice(2, 66)}`, 'InvoicePaid payee word', 'MALFORMED_INVOICE_PAID_LOG');
    if (payee === ZERO_ADDRESS) {
      throw new RpcVerificationError('MALFORMED_INVOICE_PAID_LOG', 'InvoicePaid payee must be nonzero.');
    }
    const amountMicro = BigInt(`0x${log.data.slice(66, 130)}`);
    if (amountMicro === 0n) {
      throw new RpcVerificationError('MALFORMED_INVOICE_PAID_LOG', 'InvoicePaid amountMicroUsd8 must be positive.');
    }
    const paidAt = BigInt(`0x${log.data.slice(130, 194)}`);
    const receiptHash = computeVaultReceiptHash({
      chainId: CHAIN_ID,
      vaultAddress: normalizedVault,
      invoiceId,
      idempotencyKey,
      payer,
      payee,
      amountMicro,
      paidAt,
    });

    const entry = Object.freeze({
      logIndex: decodeLogIndex(log.logIndex, 'MALFORMED_INVOICE_PAID_LOG'),
      vaultAddress: normalizedVault,
      invoiceId,
      idempotencyKey,
      payer,
      payee,
      amountMicro,
      amountMicroUsd8: amountMicro.toString(),
      formattedAmount: formatUsd8(amountMicro),
      paidAt,
      paidAtSeconds: paidAt.toString(),
      receiptHash,
    });
    LOG_RECEIPT_POSITION.set(entry, receiptIndex);
    events.push(entry);
  }

  const matchedEvents = events.filter(entry => {
    if (invoiceIdFilter && entry.invoiceId !== invoiceIdFilter) return false;
    if (keyFilter && entry.idempotencyKey !== keyFilter) return false;
    if (payerFilter && entry.payer !== payerFilter) return false;
    if (payeeFilter && entry.payee !== payeeFilter) return false;
    if (amountFilter !== null && entry.amountMicro !== amountFilter) return false;
    return true;
  });

  return Object.freeze({
    vaultAddress: normalizedVault,
    invoicePaidTopic: INVOICE_PAID_EVENT_TOPIC,
    events: Object.freeze(events),
    matchedEvents: Object.freeze(matchedEvents),
    otherEmitterAddresses: Object.freeze([...otherEmitterAddresses]),
  });
}

export function verifyVaultSettlementReceipt(
  receipt,
  {
    vaultAddress,
    expectedInvoiceId,
    expectedIdempotencyKey,
    expectedPayee,
    expectedAmountMicro,
    expectedPayer,
    tokenAddress,
    contractAddress,
    expectedTxHash,
    explorerUrl = DEFAULT_EXPLORER_URL,
  } = {},
) {
  const {
    vault,
    token,
    invoiceId,
    idempotencyKey,
    payee,
    payer,
    amountMicro,
    explorerBase,
  } = parseVaultVerificationOptions({
    vaultAddress,
    expectedInvoiceId,
    expectedIdempotencyKey,
    expectedPayee,
    expectedAmountMicro,
    expectedPayer,
    tokenAddress,
    contractAddress,
    explorerUrl,
  });
  const normalizedExpectedTxHash = expectedTxHash != null ? normalizeTxHash(expectedTxHash) : null;

  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    throw new TypeError('Expected a transaction receipt object.');
  }

  let verifiedTxHash = null;
  if (normalizedExpectedTxHash != null) {
    if (receipt.transactionHash == null || (typeof receipt.transactionHash === 'string' && !receipt.transactionHash.trim())) {
      throw new RpcVerificationError(
        'RECEIPT_TX_HASH_MISSING',
        `Transaction receipt for ${normalizedExpectedTxHash} is missing transactionHash.`,
        { expectedTxHash: normalizedExpectedTxHash },
      );
    }
    try {
      verifiedTxHash = normalizeTxHash(receipt.transactionHash);
    } catch {
      throw new RpcVerificationError(
        'INVALID_RPC_RESPONSE',
        'Transaction receipt transactionHash must be a 32-byte 0x-prefixed hex hash.',
        { expectedTxHash: normalizedExpectedTxHash, rawTransactionHash: receipt.transactionHash },
      );
    }
    if (verifiedTxHash !== normalizedExpectedTxHash) {
      throw new RpcVerificationError(
        'RECEIPT_TX_HASH_MISMATCH',
        `Transaction receipt transactionHash ${verifiedTxHash} does not match requested ${normalizedExpectedTxHash}.`,
        { expectedTxHash: normalizedExpectedTxHash, actualTxHash: verifiedTxHash },
      );
    }
  } else if (receipt.transactionHash != null) {
    try {
      verifiedTxHash = normalizeTxHash(receipt.transactionHash);
    } catch {
      throw new RpcVerificationError(
        'INVALID_RPC_RESPONSE',
        'Transaction receipt transactionHash must be a 32-byte 0x-prefixed hex hash.',
        { rawTransactionHash: receipt.transactionHash },
      );
    }
  }

  const explorerTxUrl = verifiedTxHash ? buildExplorerTxUrl(verifiedTxHash, explorerBase) : null;
  const explorerVaultUrl = buildExplorerAddressUrl(vault, explorerBase);
  const explorerPayeeUrl = buildExplorerAddressUrl(payee, explorerBase);

  parseReceiptStatus(receipt.status, verifiedTxHash, explorerTxUrl);

  const parsedVault = parseInvoicePaidLogs(receipt, { vaultAddress: vault });
  if (parsedVault.events.length === 0) {
    throw new RpcVerificationError(
      'VAULT_EVENT_NOT_FOUND',
      `No InvoicePaid logs emitted by vault contract ${vault}.`,
      {
        vaultAddress: vault,
        observedVaultEmitters: parsedVault.otherEmitterAddresses,
        txHash: verifiedTxHash,
      },
    );
  }

  const invoiceIdMatches = parsedVault.events.filter(entry => entry.invoiceId === invoiceId);
  if (invoiceIdMatches.length === 0) {
    throw new RpcVerificationError(
      'VAULT_INVOICE_ID_MISMATCH',
      `No InvoicePaid event from ${vault} matched expected invoiceId ${invoiceId}.`,
      {
        vaultAddress: vault,
        expectedInvoiceId: invoiceId,
        observedInvoiceIds: parsedVault.events.map(entry => entry.invoiceId),
        txHash: verifiedTxHash,
      },
    );
  }
  if (invoiceIdMatches.length > 1) {
    throw new RpcVerificationError(
      'DUPLICATE_VAULT_EVENT',
      `Multiple InvoicePaid logs found for invoiceId ${invoiceId} in the same receipt.`,
      {
        vaultAddress: vault,
        expectedInvoiceId: invoiceId,
        matchCount: invoiceIdMatches.length,
        txHash: verifiedTxHash,
      },
    );
  }

  const keyMatches = idempotencyKey
    ? invoiceIdMatches.filter(entry => entry.idempotencyKey === idempotencyKey)
    : invoiceIdMatches;
  if (keyMatches.length === 0) {
    throw new RpcVerificationError(
      'VAULT_IDEMPOTENCY_KEY_MISMATCH',
      `No InvoicePaid event from ${vault} matched expected idempotencyKey ${idempotencyKey}.`,
      {
        vaultAddress: vault,
        expectedInvoiceId: invoiceId,
        expectedIdempotencyKey: idempotencyKey,
        observedIdempotencyKeys: invoiceIdMatches.map(entry => entry.idempotencyKey),
        txHash: verifiedTxHash,
      },
    );
  }

  const participantMatches = keyMatches.filter(entry => entry.payee === payee && (!payer || entry.payer === payer));
  if (participantMatches.length === 0) {
    throw new RpcVerificationError(
      'VAULT_PARTICIPANT_MISMATCH',
      `No InvoicePaid event matched expected payee ${payee}${payer ? ` and payer ${payer}` : ''}.`,
      {
        vaultAddress: vault,
        expectedInvoiceId: invoiceId,
        expectedPayee: payee,
        expectedPayer: payer,
        txHash: verifiedTxHash,
      },
    );
  }

  const amountMatches = participantMatches.filter(entry => entry.amountMicro === amountMicro);
  if (amountMatches.length === 0) {
    throw new RpcVerificationError(
      'VAULT_AMOUNT_MISMATCH',
      `InvoicePaid amount does not match expected ${amountMicro} micro-units.`,
      {
        vaultAddress: vault,
        expectedInvoiceId: invoiceId,
        expectedAmountMicro: amountMicro.toString(),
        observedAmountsMicro: participantMatches.map(entry => entry.amountMicroUsd8),
        txHash: verifiedTxHash,
      },
    );
  }

  const matchedInvoicePaid = amountMatches[0];
  const parsedTransfers = parseTusd8TransferLogs(receipt, { contractAddress: token });
  if (parsedTransfers.transfers.length === 0) {
    throw new RpcVerificationError(
      'TOKEN_TRANSFER_NOT_FOUND',
      `No paired tUSD8 Transfer logs found for token contract ${token}.`,
      { tokenAddress: token, vaultAddress: vault, txHash: verifiedTxHash },
    );
  }

  const pairedParticipantTransfers = parsedTransfers.transfers.filter(
    entry => entry.from === matchedInvoicePaid.payer && entry.to === matchedInvoicePaid.payee,
  );
  if (pairedParticipantTransfers.length === 0) {
    throw new RpcVerificationError(
      'PAIRED_TRANSFER_PARTICIPANT_MISMATCH',
      `No paired tUSD8 Transfer moved funds from ${matchedInvoicePaid.payer} to ${matchedInvoicePaid.payee}.`,
      {
        tokenAddress: token,
        vaultAddress: vault,
        expectedFrom: matchedInvoicePaid.payer,
        expectedTo: matchedInvoicePaid.payee,
        txHash: verifiedTxHash,
      },
    );
  }

  const pairedExactTransfers = pairedParticipantTransfers.filter(
    entry => entry.amountMicro === matchedInvoicePaid.amountMicro,
  );
  if (pairedExactTransfers.length === 0) {
    throw new RpcVerificationError(
      'PAIRED_TRANSFER_AMOUNT_MISMATCH',
      `Paired tUSD8 Transfer amount does not match exact InvoicePaid amount ${matchedInvoicePaid.amountMicro} micro-units.`,
      {
        tokenAddress: token,
        vaultAddress: vault,
        expectedAmountMicro: matchedInvoicePaid.amountMicroUsd8,
        observedAmountsMicro: pairedParticipantTransfers.map(entry => entry.amountMicroUsd8),
        txHash: verifiedTxHash,
      },
    );
  }

  const allOrderedLogs = [...parsedVault.events, ...parsedTransfers.transfers];
  const hasExplicitLogIndex = allOrderedLogs.every(entry => entry.logIndex != null);
  const hasMissingLogIndex = allOrderedLogs.every(entry => entry.logIndex == null);
  if (!hasExplicitLogIndex && !hasMissingLogIndex) {
    throw new RpcVerificationError(
      'MALFORMED_RECEIPT_LOG_INDEX',
      'Transaction receipt mixes explicit and missing logIndex values across Vault and Transfer logs.',
      { vaultAddress: vault, tokenAddress: token, txHash: verifiedTxHash },
    );
  }
  const getLogOrder = hasExplicitLogIndex
    ? entry => entry.logIndex
    : entry => LOG_RECEIPT_POSITION.get(entry);

  const paidOrder = getLogOrder(matchedInvoicePaid);
  let prevVaultPaidOrder = null;
  for (const event of parsedVault.events) {
    if (event === matchedInvoicePaid) continue;
    const eventOrder = getLogOrder(event);
    if (eventOrder === paidOrder) {
      throw new RpcVerificationError(
        'MALFORMED_INVOICE_PAID_LOG',
        `Duplicate logIndex ${paidOrder} shared across multiple InvoicePaid logs.`,
        { vaultAddress: vault, logIndex: matchedInvoicePaid.logIndex, txHash: verifiedTxHash },
      );
    }
    if (eventOrder < paidOrder && (prevVaultPaidOrder === null || eventOrder > prevVaultPaidOrder)) {
      prevVaultPaidOrder = eventOrder;
    }
  }

  const windowExactTransfers = pairedExactTransfers.filter(entry => {
    const transferOrder = getLogOrder(entry);
    return transferOrder < paidOrder && (prevVaultPaidOrder === null || transferOrder > prevVaultPaidOrder);
  });
  if (windowExactTransfers.length === 0) {
    throw new RpcVerificationError(
      'PAIRED_TRANSFER_ORDER_MISMATCH',
      `No paired tUSD8 Transfer preceded InvoicePaid within its settlement window.`,
      {
        tokenAddress: token,
        vaultAddress: vault,
        vaultLogIndex: matchedInvoicePaid.logIndex,
        previousVaultLogIndex: prevVaultPaidOrder,
        observedTransferLogIndices: pairedExactTransfers.map(entry => entry.logIndex),
        txHash: verifiedTxHash,
      },
    );
  }
  if (windowExactTransfers.length > 1) {
    throw new RpcVerificationError(
      'AMBIGUOUS_PAIRED_TRANSFER',
      `Multiple matching tUSD8 Transfer logs preceded InvoicePaid within the same settlement window.`,
      {
        tokenAddress: token,
        vaultAddress: vault,
        vaultLogIndex: matchedInvoicePaid.logIndex,
        previousVaultLogIndex: prevVaultPaidOrder,
        matchedTransferLogIndices: windowExactTransfers.map(entry => entry.logIndex),
        txHash: verifiedTxHash,
      },
    );
  }

  const matchedTransfer = windowExactTransfers[0];

  const blockNumber = receipt.blockNumber != null ? Number(parseHexQuantity(receipt.blockNumber, 'blockNumber')) : null;
  const transactionIndex = receipt.transactionIndex != null
    ? Number(parseHexQuantity(receipt.transactionIndex, 'transactionIndex'))
    : null;

  return Object.freeze({
    verified: true,
    settlementType: 'vault',
    chainId: CHAIN_ID,
    chainIdHex: CHAIN_ID_HEX,
    txHash: verifiedTxHash,
    blockNumber,
    blockHash: typeof receipt.blockHash === 'string' ? receipt.blockHash : null,
    transactionIndex,
    status: '0x1',
    vaultAddress: vault,
    tokenAddress: token,
    contractAddress: token,
    invoiceId: matchedInvoicePaid.invoiceId,
    idempotencyKey: matchedInvoicePaid.idempotencyKey,
    payer: matchedInvoicePaid.payer,
    payee: matchedInvoicePaid.payee,
    amountMicro: matchedInvoicePaid.amountMicro,
    amountMicroUsd8: matchedInvoicePaid.amountMicroUsd8,
    formattedAmount: matchedInvoicePaid.formattedAmount,
    paidAt: matchedInvoicePaid.paidAt,
    paidAtSeconds: matchedInvoicePaid.paidAtSeconds,
    receiptHash: matchedInvoicePaid.receiptHash,
    matchedVaultLogIndex: matchedInvoicePaid.logIndex,
    matchedTransferLogIndex: matchedTransfer.logIndex,
    matchedInvoicePaid,
    matchedTransfer,
    invoicePaidEvents: parsedVault.events,
    transfers: parsedTransfers.transfers,
    explorerTxUrl,
    explorerVaultUrl,
    explorerPayeeUrl,
  });
}

export async function verifyVaultSettlementTx(
  txHash,
  {
    vaultAddress,
    expectedInvoiceId,
    expectedIdempotencyKey,
    expectedPayee,
    expectedAmountMicro,
    expectedPayer,
    tokenAddress,
    contractAddress,
    fetchImpl,
    rpcUrl = DEFAULT_RPC_URL,
    explorerUrl = DEFAULT_EXPLORER_URL,
    timeoutMs,
  } = {},
) {
  const normalizedHash = normalizeTxHash(txHash);
  const validated = parseVaultVerificationOptions({
    vaultAddress,
    expectedInvoiceId,
    expectedIdempotencyKey,
    expectedPayee,
    expectedAmountMicro,
    expectedPayer,
    tokenAddress,
    contractAddress,
    explorerUrl,
  });
  const explorerTxUrl = buildExplorerTxUrl(normalizedHash, validated.explorerBase);

  await assertAevumChainId({ fetchImpl, rpcUrl, timeoutMs });
  const receipt = await getTransactionReceipt(normalizedHash, { fetchImpl, rpcUrl, timeoutMs });
  if (receipt === null) {
    throw new RpcVerificationError('TX_PENDING', `Transaction ${normalizedHash} is still pending.`, {
      txHash: normalizedHash,
      explorerTxUrl,
    });
  }

  return verifyVaultSettlementReceipt(receipt, {
    vaultAddress: validated.vault,
    expectedInvoiceId: validated.invoiceId,
    expectedIdempotencyKey: validated.idempotencyKey ?? undefined,
    expectedPayee: validated.payee,
    expectedAmountMicro: validated.amountMicro,
    expectedPayer: validated.payer ?? undefined,
    tokenAddress: validated.token,
    expectedTxHash: normalizedHash,
    explorerUrl: validated.explorerBase,
  });
}
