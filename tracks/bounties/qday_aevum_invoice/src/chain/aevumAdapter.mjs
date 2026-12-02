export const CHAIN_ID = 44005;
export const TOKEN = Object.freeze({ symbol: 'tUSD8', decimals: 6 });
export const ZERO_ADDRESS = '0x' + '0'.repeat(40);
export const MAX_UINT256 = (1n << 256n) - 1n;
export const MAX_UINT64 = (1n << 64n) - 1n;

const MASK = MAX_UINT64;
const ROTATION = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
const ROUND_CONSTANTS = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];

function rotate(value, offset) {
  const bits = BigInt(offset);
  return ((value << bits) | (value >> (64n - bits))) & MASK;
}

function permute(state) {
  const parity = Array(5);
  const lanes = Array(25);
  for (const roundConstant of ROUND_CONSTANTS) {
    for (let x = 0; x < 5; x++) {
      parity[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
    }
    for (let x = 0; x < 5; x++) {
      const delta = parity[(x + 4) % 5] ^ rotate(parity[(x + 1) % 5], 1);
      for (let y = 0; y < 5; y++) {
        const index = x + 5 * y;
        lanes[y + 5 * ((2 * x + 3 * y) % 5)] = rotate(state[index] ^ delta, ROTATION[index]);
      }
    }
    for (let y = 0; y < 25; y += 5) {
      for (let x = 0; x < 5; x++) {
        state[y + x] = lanes[y + x] ^ (~lanes[y + (x + 1) % 5] & lanes[y + (x + 2) % 5]);
      }
    }
    state[0] ^= roundConstant;
  }
}

// Ethereum uses Keccak padding (0x01), distinct from the SHA3-256 padding used by Node crypto.
export function keccak256(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  const rate = 136;
  const padded = new Uint8Array(bytes.length + rate - (bytes.length % rate));
  padded.set(bytes);
  padded[bytes.length] = 0x01;
  padded[padded.length - 1] |= 0x80;
  const blocks = new DataView(padded.buffer);
  const state = Array(25).fill(0n);
  for (let offset = 0; offset < padded.length; offset += rate) {
    for (let lane = 0; lane < rate / 8; lane++) {
      state[lane] ^= blocks.getBigUint64(offset + lane * 8, true);
    }
    permute(state);
  }
  const digest = new DataView(new ArrayBuffer(32));
  for (let lane = 0; lane < 4; lane++) digest.setBigUint64(lane * 8, state[lane], true);
  return '0x' + Array.from(new Uint8Array(digest.buffer), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function checksumAddress(address) {
  if (typeof address !== 'string' || address.length !== 42 || !/^0x[0-9a-fA-F]{40}$/.test(address)) {
    throw new TypeError('Expected a 20-byte Ethereum address.');
  }
  const hex = address.slice(2);
  const lower = hex.toLowerCase();
  const hash = keccak256(lower).slice(2);
  const checked = Array.from(lower, (char, index) => parseInt(hash[index], 16) >= 8 ? char.toUpperCase() : char).join('');
  if (hex !== lower && hex !== hex.toUpperCase() && hex !== checked) {
    throw new TypeError('The mixed-case address has an invalid EIP-55 checksum.');
  }
  return `0x${checked}`;
}

function uintWord(value, max = MAX_UINT256) {
  if (typeof value !== 'bigint' || value < 0n || value > max) {
    throw new TypeError('Expected an unsigned BigInt in the ABI type range.');
  }
  return value.toString(16).padStart(64, '0');
}

function addressWord(value) {
  return checksumAddress(value).slice(2).toLowerCase().padStart(64, '0');
}

function bytesWord(value) {
  if (typeof value !== 'string' || value.length !== 66 || !/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new TypeError('Expected 32 bytes of prefixed hexadecimal.');
  }
  return value.slice(2).toLowerCase();
}

function callData(signature, ...words) {
  return keccak256(signature).slice(0, 10) + words.join('');
}

function publicHttpsUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new TypeError('Use a public HTTPS endpoint without credentials, a query, or a fragment.');
  }
  return url.href;
}

export class JsonRpcAevumTransport {
  constructor({ provider, rpcUrl, explorerUrl } = {}) {
    this.provider = provider;
    this.chain = Object.freeze({
      chainId: `0x${CHAIN_ID.toString(16)}`,
      chainName: 'QDay Aevum Testnet',
      nativeCurrency: Object.freeze({ name: 'tQDAY', symbol: 'tQDAY', decimals: 18 }),
      rpcUrls: Object.freeze(rpcUrl ? [publicHttpsUrl(rpcUrl)] : []),
      ...(explorerUrl ? { blockExplorerUrls: Object.freeze([publicHttpsUrl(explorerUrl)]) } : {}),
    });
  }

  buildAddChainRequest() {
    return { method: 'wallet_addEthereumChain', params: [this.chain] };
  }

  async addChain() {
    if (!this.chain.rpcUrls.length) throw new Error('Configure a public Aevum RPC URL first.');
    return this.provider.request(this.buildAddChainRequest());
  }

  buildBalanceOf(token, account) {
    return { to: checksumAddress(token), data: callData('balanceOf(address)', addressWord(account)) };
  }

  buildApprove(token, vault, amount) {
    return { to: checksumAddress(token), data: callData('approve(address,uint256)', addressWord(vault), uintWord(amount)) };
  }

  buildCreateInvoice(vault, { invoiceId, payee, payer = ZERO_ADDRESS, amount, expiresAt = 0n, memoHash }) {
    return {
      to: checksumAddress(vault),
      data: callData('createInvoice(bytes32,address,address,uint256,uint64,bytes32)',
        bytesWord(invoiceId), addressWord(payee), addressWord(payer), uintWord(amount), uintWord(expiresAt, MAX_UINT64), bytesWord(memoHash)),
    };
  }

  buildPayInvoice(vault, invoiceId, key) {
    return { to: checksumAddress(vault), data: callData('payInvoice(bytes32,bytes32)', bytesWord(invoiceId), bytesWord(key)) };
  }

  buildCancelInvoice(vault, invoiceId) {
    return { to: checksumAddress(vault), data: callData('cancelInvoice(bytes32)', bytesWord(invoiceId)) };
  }

  buildGetInvoice(vault, invoiceId) {
    return { to: checksumAddress(vault), data: callData('getInvoice(bytes32)', bytesWord(invoiceId)) };
  }

  buildGetReceipt(vault, invoiceId) {
    return { to: checksumAddress(vault), data: callData('getReceipt(bytes32)', bytesWord(invoiceId)) };
  }

  async read(call, blockTag = 'latest') {
    return this.provider.request({ method: 'eth_call', params: [call, blockTag] });
  }
}

export class LedgerError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const SIMULATED_VAULT = '0x' + '0'.repeat(39) + '1';

export class SimulatedAevumLedger {
  #balances = new Map();
  #receipts = new Map();
  #keys = new Set();
  #clock;
  #beforeTransfer;
  #transferTimeoutMs;

  constructor({ balances = {}, clock = () => Math.floor(Date.now() / 1000), beforeTransfer, transferTimeoutMs = 5000 } = {}) {
    if (!Number.isInteger(transferTimeoutMs) || transferTimeoutMs < 1 || transferTimeoutMs > 2_147_483_647) {
      throw new TypeError('Use a positive timeout in milliseconds within the timer range.');
    }
    this.#clock = clock;
    this.#beforeTransfer = beforeTransfer;
    this.#transferTimeoutMs = transferTimeoutMs;
    for (const [address, balance] of Object.entries(balances)) this.setBalance(address, balance);
  }

  get chainId() { return CHAIN_ID; }
  get token() { return TOKEN; }

  getBalance(address) {
    return this.#balances.get(checksumAddress(address)) ?? 0n;
  }

  setBalance(address, amount) {
    uintWord(amount);
    this.#balances.set(checksumAddress(address), amount);
  }

  getReceipts() {
    return [...this.#receipts.values()];
  }

  async #waitForTransfer(payment) {
    if (!this.#beforeTransfer) return;
    // The hook can delay or reject settlement. Only settle() can commit a transfer.
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Simulated transfer timed out.')), this.#transferTimeoutMs);
    });
    try {
      await Promise.race([deadline, this.#beforeTransfer(Object.freeze({ ...payment }))]);
    } finally {
      clearTimeout(timer);
    }
  }

  async settle(payment) {
    const { invoiceId, key, payer, payee, amount, expiresAt } = payment;
    if (typeof amount !== 'bigint' || amount <= 0n || amount > MAX_UINT256) {
      throw new LedgerError('INVALID_AMOUNT', 'The payment amount must fit in a positive uint256.');
    }
    const from = checksumAddress(payer);
    const to = checksumAddress(payee);
    if (from === ZERO_ADDRESS || to === ZERO_ADDRESS) {
      throw new LedgerError('INVALID_ADDRESS', 'Both payment accounts must be nonzero.');
    }

    await this.#waitForTransfer(payment);
    // Run all checks against current state and commit without yielding to another payment.
    if (this.#receipts.has(invoiceId)) throw new LedgerError('ALREADY_PAID', 'This invoice is already paid.');
    if (this.#keys.has(key)) throw new LedgerError('IDEMPOTENCY_CONFLICT', 'This payment key is already used.');
    const paidAt = this.#clock();
    if (expiresAt !== 0 && expiresAt <= paidAt) throw new LedgerError('INVOICE_EXPIRED', 'The invoice has expired.');

    const payerBefore = this.#balances.get(from) ?? 0n;
    const payeeBefore = this.#balances.get(to) ?? 0n;
    if (payerBefore < amount) throw new LedgerError('INSUFFICIENT_BALANCE', 'The payer has insufficient tUSD8.');
    if (from === to || payeeBefore + amount > MAX_UINT256) {
      throw new LedgerError('BALANCE_DELTA_MISMATCH', 'The payee cannot receive the exact invoice amount.');
    }

    const blockNumber = this.#receipts.size + 1;
    const packed = uintWord(BigInt(CHAIN_ID)) + SIMULATED_VAULT.slice(2)
      + keccak256(invoiceId).slice(2) + keccak256(key).slice(2) + from.slice(2) + to.slice(2)
      + uintWord(amount) + uintWord(BigInt(paidAt));
    const packedBytes = Uint8Array.from(packed.match(/../g), byte => Number.parseInt(byte, 16));
    const receiptHash = keccak256(packedBytes);
    const txHash = keccak256(`aevum-simulation:${blockNumber}:${receiptHash}`);
    const event = Object.freeze({ event: 'InvoicePaid', invoiceId, idempotencyKey: key,
      payer: from, payee: to, amountMicroUsd8: amount.toString(), paidAt });
    const receipt = Object.freeze({ ...event, chainId: CHAIN_ID, blockNumber, txHash, receiptHash,
      logs: Object.freeze([event]) });

    this.#balances.set(from, payerBefore - amount);
    this.#balances.set(to, payeeBefore + amount);
    this.#keys.add(key);
    this.#receipts.set(invoiceId, receipt);
    return receipt;
  }
}
