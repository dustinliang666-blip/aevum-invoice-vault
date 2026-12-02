import { checksumAddress, LedgerError, MAX_UINT256, SimulatedAevumLedger, ZERO_ADDRESS } from '../chain/aevumAdapter.mjs';

const SCALE = 1_000_000n;
const decimal = /^([0-9]+)(?:\.([0-9]{1,6}))?(?![\s\S])/;
const unsignedInteger = /^[0-9]+(?![\s\S])/;

export function parseUsd8(input) {
  if (typeof input === 'bigint' && input >= 0n) return input;
  const match = typeof input === 'string' && decimal.exec(input);
  if (!match) throw new TypeError('Use a nonnegative decimal string with at most 6 decimal places, or BigInt micro-units.');
  return BigInt(match[1]) * SCALE + BigInt((match[2] ?? '').padEnd(6, '0'));
}

function parseMicroUnits(input) {
  if (typeof input === 'bigint' && input >= 0n) return input;
  if (typeof input === 'string' && unsignedInteger.test(input)) return BigInt(input);
  throw new TypeError('Use a nonnegative integer string or BigInt for micro-units.');
}

export function formatUsd8(input) {
  const amount = parseMicroUnits(input);
  return `${amount / SCALE}.${(amount % SCALE).toString().padStart(6, '0')}`;
}

export class InvoiceError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function validateFields(input, allowed) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key))) {
    throw new InvoiceError(400, 'INVALID_PAYLOAD', 'The request contains an invalid or unexpected field.');
  }
}

function requireAddress(input, field) {
  try {
    const address = checksumAddress(input);
    if (address !== ZERO_ADDRESS) return address;
  } catch {
    // Present the same field-specific error for a malformed address and a bad checksum.
  }
  throw new InvoiceError(400, 'INVALID_ADDRESS', `${field} must be a valid nonzero Ethereum address with a correct EIP-55 checksum if mixed case.`);
}

function requireAmount(input, parse) {
  let amount;
  try {
    amount = parse(input);
  } catch {
    throw new InvoiceError(400, 'INVALID_AMOUNT', 'Use a string representing the amount with the specified precision.');
  }
  if (amount === 0n || amount > MAX_UINT256) {
    throw new InvoiceError(400, 'INVALID_AMOUNT', 'The payment amount must fit in a positive uint256.');
  }
  return amount;
}

function merchantName(input) {
  if (typeof input !== 'string' || !input.trim() || input.length > 120) {
    throw new InvoiceError(400, 'INVALID_PAYEE_NAME', 'Enter a payee name of 1–120 characters.');
  }
  return input.trim();
}

function normalizeName(name) {
  return name.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
}

const VERIFICATION = Object.freeze({
  EXACT_MATCH: null,
  NAME_MISMATCH: 'The name does not match this account’s registered names. Check the invoice and payee before paying.',
  UNVERIFIED_PAYEE: 'This account has no registered merchant name. Confirm the account independently before paying.',
});

function classifyPayee(names, claimed, entered) {
  let copStatus = 'UNVERIFIED_PAYEE';
  if (names) {
    copStatus = names.has(normalizeName(claimed)) && names.has(normalizeName(entered)) ? 'EXACT_MATCH' : 'NAME_MISMATCH';
  }
  return Object.freeze({ copStatus, riskWarning: VERIFICATION[copStatus] });
}

class SerialQueue {
  #tails = new Map();

  async run(key, fn) {
    const previous = this.#tails.get(key);
    let release;
    const tail = new Promise(resolve => { release = resolve; });
    this.#tails.set(key, tail);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
    }
  }
}

function assertOpen(invoice) {
  if (invoice.status === 'PAID') throw new InvoiceError(409, 'ALREADY_PAID', 'This invoice is already paid.');
  if (invoice.status !== 'OPEN') throw new InvoiceError(422, 'INVOICE_NOT_OPEN', 'This invoice was cancelled.');
}

export class InvoiceEngine {
  #invoices = new Map();
  #replays = new Map();
  #invoiceQueue = new SerialQueue();
  #keyQueue = new SerialQueue();
  #merchants = new Map();
  #sequence = 0;
  #clock;
  #ledger;

  constructor({ merchants = [], clock = () => Math.floor(Date.now() / 1000), ledger = new SimulatedAevumLedger({ clock }) } = {}) {
    this.#clock = clock;
    this.#ledger = ledger;
    for (const { address, name, aliases = [] } of merchants) {
      const payee = requireAddress(address, 'Merchant address');
      if (this.#merchants.has(payee)) throw new TypeError('Each merchant address must be registered once.');
      this.#merchants.set(payee, new Set([name, ...aliases].map(name => normalizeName(merchantName(name)))));
    }
  }

  listInvoices() {
    return [...this.#invoices.values()];
  }

  getInvoice(invoiceId) {
    const invoice = this.#invoices.get(invoiceId);
    if (!invoice) throw new InvoiceError(404, 'INVOICE_NOT_FOUND', 'Invoice not found.');
    return invoice;
  }

  createInvoice(input) {
    validateFields(input, ['payee', 'payeeName', 'payer', 'amount', 'expiresAt', 'memo']);
    const { expiresAt = 0, memo = '' } = input;
    const payee = requireAddress(input.payee, 'Payee');
    const payeeName = merchantName(input.payeeName);
    const payer = input.payer == null ? null : requireAddress(input.payer, 'Payer');
    const amount = requireAmount(input.amount, parseUsd8);
    if (!Number.isSafeInteger(expiresAt) || (expiresAt !== 0 && expiresAt <= this.#clock())) {
      throw new InvoiceError(400, 'INVALID_EXPIRY', 'Use 0 or a future Unix timestamp in seconds.');
    }
    if (typeof memo !== 'string' || memo.length > 240) {
      throw new InvoiceError(400, 'INVALID_MEMO', 'Use at most 240 characters for the memo.');
    }
    const invoiceId = `INV-${String(++this.#sequence).padStart(4, '0')}`;
    const invoice = Object.freeze({ invoiceId, payee, payeeName, payer, amountMicroUsd8: amount.toString(),
      expiresAt, memo, status: 'OPEN', verification: null, receipt: null });
    this.#invoices.set(invoiceId, invoice);
    return invoice;
  }

  async verifyPayee(invoiceId, input) {
    validateFields(input, ['payeeName']);
    const entered = merchantName(input.payeeName);
    return this.#invoiceQueue.run(invoiceId, () => {
      const invoice = this.getInvoice(invoiceId);
      assertOpen(invoice);
      const verification = classifyPayee(this.#merchants.get(invoice.payee), invoice.payeeName, entered);
      this.#invoices.set(invoiceId, Object.freeze({ ...invoice, verification }));
      return verification;
    });
  }

  async cancelInvoice(invoiceId) {
    return this.#invoiceQueue.run(invoiceId, () => {
      const invoice = this.getInvoice(invoiceId);
      assertOpen(invoice);
      const cancelled = Object.freeze({ ...invoice, status: 'CANCELLED' });
      this.#invoices.set(invoiceId, cancelled);
      return cancelled;
    });
  }

  async payInvoice(invoiceId, key, input) {
    if (typeof key !== 'string' || !key.length || key.length > 128 || /[^A-Za-z0-9._:-]/.test(key)) {
      throw new InvoiceError(400, 'INVALID_IDEMPOTENCY_KEY', 'Use 1–128 letters, digits, periods, underscores, colons, or hyphens for the payment key.');
    }
    validateFields(input, ['payer', 'amountMicroUsd8']);
    const payer = requireAddress(input.payer, 'Payer');
    const amount = requireAmount(input.amountMicroUsd8, parseMicroUnits);
    const amountMicroUsd8 = amount.toString();

    // Every payment takes the key lock first. Other invoice mutations take only the invoice lock.
    return this.#keyQueue.run(key, () => this.#invoiceQueue.run(invoiceId, async () => {
      const previous = this.#replays.get(key);
      if (previous) {
        if (previous.invoiceId !== invoiceId || previous.payer !== payer || previous.amountMicroUsd8 !== amountMicroUsd8) {
          throw new InvoiceError(409, 'IDEMPOTENCY_CONFLICT', 'This payment key belongs to a different request.');
        }
        return { idempotentReplay: true, chargedMicroUsd8: '0', receipt: previous.receipt };
      }
      const invoice = this.getInvoice(invoiceId);
      assertOpen(invoice);
      if (invoice.expiresAt !== 0 && invoice.expiresAt <= this.#clock()) {
        throw new InvoiceError(422, 'INVOICE_EXPIRED', 'The invoice has expired.');
      }
      if (invoice.payer && invoice.payer !== payer) {
        throw new InvoiceError(422, 'PAYER_MISMATCH', 'This invoice is restricted to its designated payer.');
      }
      if (amountMicroUsd8 !== invoice.amountMicroUsd8) {
        throw new InvoiceError(422, 'AMOUNT_MISMATCH', 'The payment must equal the invoice amount.');
      }
      if (invoice.verification?.copStatus !== 'EXACT_MATCH') {
        throw new InvoiceError(422, 'PAYEE_NOT_CONFIRMED', 'Confirm the registered payee name before paying.');
      }

      let receipt;
      try {
        receipt = await this.#ledger.settle({ invoiceId, key, payer, payee: invoice.payee, amount, expiresAt: invoice.expiresAt });
      } catch (error) {
        if (error instanceof LedgerError) {
          const conflict = error.code === 'ALREADY_PAID' || error.code === 'IDEMPOTENCY_CONFLICT';
          throw new InvoiceError(conflict ? 409 : 422, error.code, error.message);
        }
        throw new InvoiceError(503, 'TRANSPORT_FAILURE', 'The simulator failed before settlement. Retry the same payment.');
      }
      this.#invoices.set(invoiceId, Object.freeze({ ...invoice, status: 'PAID', receipt }));
      this.#replays.set(key, { invoiceId, payer, amountMicroUsd8, receipt });
      return { idempotentReplay: false, chargedMicroUsd8: amountMicroUsd8, receipt };
    }));
  }
}
