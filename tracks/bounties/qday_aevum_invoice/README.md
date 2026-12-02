# Aevum Invoice Vault

Phase 1 of the QDay Aevum Builder Challenge #1 Invoice Payments track. The local demo verifies a merchant name against a seeded account registry, settles the invoice once, and replays the original receipt if the same payment request is retried. [Challenge details](https://qday.io/builder-challenge)

## Run locally

From this directory with Node.js 20 or newer:

```sh
npm start
```

Open [the local workbench](http://127.0.0.1:3000). Tests use a loopback HTTP server and a stub wallet provider. The app requires zero npm installs.

```sh
OMP_NUM_THREADS=1 node --test --experimental-test-coverage test/*.test.mjs
```

In PowerShell:

```powershell
$env:OMP_NUM_THREADS = '1'
npm test
```

The container runs as the image’s `node` user and checks `GET /health`.

```sh
docker build -t aevum-invoice .
docker run --rm -p 127.0.0.1:3000:3000 aevum-invoice
```

## Demo

1. Create the prefilled **Northstar Studio** invoice for `125.450000 tUSD8`. The simulated payer starts with `2500.000000 tUSD8`.
2. Verify `Northstar Studios` to see the name mismatch warning and blocked payment. Verify `Northstar Studio` or the registered alias `Northstar Design` to see the exact match.
3. Pay in tUSD8. The payer balance falls to `2374.550000 tUSD8` and the receipt audit log gains one `InvoicePaid` event with a simulated block number, timestamp, transaction hash, and receipt hash.
4. Click **Retry Same Payment (Idempotency Proof)**. The retry debit shows `0.000000 tUSD8` and the retry transaction hash matches the one in the single audit row. The payer balance stays at `2374.550000 tUSD8`.
5. Open the EIP-3085 panel to see the wallet request. Set `AEVUM_RPC_URL` to the official public HTTPS RPC endpoint to enable **Add QDay Aevum**. Set `AEVUM_EXPLORER_URL` to include the official explorer. Wallet setup requires an injected EIP-1193 provider. Invoice payments on the page use the simulated ledger.

## Architecture

```mermaid
flowchart LR
    UI[Invoice workbench] --> API[Node HTTP API]
    API --> Engine[CoP registry and invoice engine]
    Engine --> Locks[Payment key and invoice queues]
    Locks --> Ledger[Simulated tUSD8 ledger and receipts]
    UI --> Wallet[EIP-3085 wallet setup]
    Builder[Wallet calldata builder] -. Phase 2 .-> Vault[Solidity invoice vault]
    Vault -. Phase 2 .-> Token[tUSD8 ERC-20]
```

The engine normalizes merchant names and validates Ethereum addresses, including checksums on mixed-case addresses. Money uses six-decimal `BigInt` micro-units internally. The simulator commits balances, the key and the receipt together after validation. The HTTP server stores demo invoices, balances, and replay records in memory for one process. A restart resets the demo. Use it as a local workbench. HTTP callers share the seeded simulation accounts and have no wallet authentication. The contract enforces creator/payee cancellation and designated-payer payment on-chain. Payee name verification happens in the application.

### HTTP API

All POST bodies use `application/json` and are limited to 16 KiB. The amount is a decimal **string** when creating an invoice and an integer micro-unit **string** when paying. `expiresAt` takes a Unix timestamp in seconds. Omit it or send `0` for no expiry. Omit `payer` on creation to allow any payer.

| Method and path | Body or result |
| --- | --- |
| `GET /health` | `status` and `mode` |
| `GET /api/config` | Chain, token, merchant, wallet request, and simulated balances |
| `GET /api/invoices` | All invoices and their receipts |
| `GET /api/invoices/:id` | A single invoice |
| `POST /api/invoices` | `payee`, `payeeName`, `amount`, optional `payer`, `expiresAt`, `memo` |
| `POST /api/invoices/:id/verify-payee` | `payeeName` |
| `POST /api/invoices/:id/pay` | `payer`, `amountMicroUsd8`, and `Idempotency-Key` header or `idempotencyKey` body field |
| `POST /api/invoices/:id/cancel` | `{}` |

A successful initial payment returns `200`, `idempotentReplay: false`, `chargedMicroUsd8`, and the receipt. Reusing the key with the same normalized payer, invoice, and amount returns `200` with `idempotentReplay: true`, `chargedMicroUsd8: "0"`, and the original receipt. Reusing a successful key with another payload or paying a settled invoice with a new key returns `409`. Failed attempts leave the key available for retry. A rejected simulation transport call occurs before ledger settlement.

## Phase 2 · Aevum Testnet deployment checklist

- [ ] Confirm the official RPC, explorer, faucet, and tUSD8 contract address. Verify `eth_chainId` returns `0xabe5` (44005), `tQDAY` is the 18-decimal gas token, and tUSD8’s deployed contract reports `decimals() == 6`. [Challenge details](https://qday.io/builder-challenge)
- [ ] Compile and locally exercise `AevumInvoiceVault.sol` with a pinned Solidity compiler compatible with `^0.8.24`. Check authorized cancellation, designated payer and expiry checks, global key reuse, and atomic rollback on false-return, no-return, and fee-on-transfer token behavior. A no-return transfer must deliver the exact amount to succeed.
- [ ] Fund dedicated testnet wallets through the official faucet. Have the wallet operator deploy the vault with the verified tUSD8 token address. Record the chain ID, vault address, token address, deployment transaction, compiler settings, and verified source.
- [ ] Wire an authenticated wallet flow to the deployed vault. Apply CoP before initiating payment. Derive the `bytes32` invoice ID, payment key, and memo hash from the exact UTF-8 inputs with Keccak-256. Approve only the invoice amount before `payInvoice`.
- [ ] Persist the payment intent and submitted transaction hash. On an uncertain response, reconcile `getInvoice`, `getReceipt`, and `InvoicePaid` against confirmed blocks before offering a retry. Return the original receipt from the application on replay.
- [ ] Demonstrate one testnet settlement with a payee balance increase of exactly the invoice amount. Reuse its key on a different invoice and try a fresh key on the paid invoice. Capture the resulting conflicts, unchanged balances, and explorer evidence for the single successful settlement.

[MIT license](LICENSE)
