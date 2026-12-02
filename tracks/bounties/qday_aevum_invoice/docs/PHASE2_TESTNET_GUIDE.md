# Phase 2 · QDay Aevum Testnet Deployment & DoraHacks Runbook

This runbook documents the verified Phase 2 parameters, client-side signing boundaries, read-only JSON-RPC verification, and DoraHacks submission checklist for **Aevum Invoice Vault** (`Invoice Payments` track).

---

## 1. Verified QDay Aevum Testnet Parameters

| Parameter | Verified Value |
| --- | --- |
| Network Name | `QDay Aevum Testnet` |
| Chain ID | `44005` (`0xabe5`) |
| HTTPS JSON-RPC | `https://rpc-test.qday.info` |
| WebSocket RPC | `wss://rpc-test.qday.info` |
| Block Explorer | `https://explorer-test.qday.info` |
| Explorer API | `https://explorer-test.qday.info/api` |
| Native Gas Token | `tQDAY` (`18` decimals) |
| Testnet Stablecoin (`tUSD8`) | `0x456569838f1d43009A91ebA4263147Afd7233483` (`6` decimals, ERC-20) |

All Phase 2 configuration constants and explorer URL validators live in [testnetConfig.mjs](../src/aevum/testnetConfig.mjs).

---

## 2. Obtaining Testnet Gas (`tQDAY`) & `tUSD8`

1. **Web Faucet (CAPTCHA-gated, human-operated)**:
   - Open [https://faucet.qday.info/en](https://faucet.qday.info/en).
   - Complete the human CAPTCHA challenge manually and request `tQDAY` to a dedicated testnet wallet address.
2. **Discord Faucet (alternative)**:
   - Join [https://discord.gg/bYPhjmrSfK](https://discord.gg/bYPhjmrSfK) and invoke the `/faucet` command in the testnet faucet channel.

---

## 3. Zero-Secret Browser-Wallet & Simulator Boundary

- **No server-side keys**: The Node.js service never holds private keys, mnemonics, signing logic, `eth_sendRawTransaction` calls, or dotenv files.
- **Current live web UI (`public/index.html` / `src/server/app.mjs`)**: Runs in **`Offline simulator`** (`mode: 'simulation'`) for local Confirmation of Payee (`EXACT_MATCH` required) and idempotent payment replay verification, paired with read-only JSON-RPC receipt verification ([rpcClient.mjs](../src/aevum/rpcClient.mjs), including strict `receipt.transactionHash === txHash` equality enforcement).
- **Pending browser-wallet signing & broadcast wiring ([walletBridge.mjs](../../qday_aevum_deploy/walletBridge.mjs))**:
  1. Client-side EIP-1193 wallet transport (`ensureAevumChain` via `eth_chainId`, `wallet_switchEthereumChain`, and `wallet_addEthereumChain` for `0xabe5`, plus `sendTusd8InvoicePayment` taking an explicit caller `from` address and sending direct ERC-20 `transfer` calldata via `encodeTusd8TransferCalldata` and `eth_sendTransaction` with exact `BigInt` 6-decimal micro-units) is implemented in the standalone companion module `tracks/bounties/qday_aevum_deploy/walletBridge.mjs` and **is not yet wired into `public/index.html`**.
  2. Live testnet settlement still requires wiring the companion wallet bridge (including account discovery such as `eth_requestAccounts` to supply `from`, or vault `approve` / `createInvoice` / `payInvoice` wiring if settling via `AevumInvoiceVault`) into the UI and human-operated contract deployment + transaction signing from a browser wallet.
- **Strictly read-only Phase 2 RPC verification** ([rpcClient.mjs](../src/aevum/rpcClient.mjs)):
  - Permitted JSON-RPC methods are strictly restricted to `eth_chainId` and `eth_getTransactionReceipt`.
  - `assertAevumChainId` rejects any endpoint returning a chain ID other than `44005` (`0xabe5`).
  - `getTransactionReceipt` requires `receipt.transactionHash` to exist, parse cleanly, and equal the requested `txHash` (`RECEIPT_TX_HASH_MISSING` / `RECEIPT_TX_HASH_MISMATCH`).
  - **Direct ERC-20 transfer verification (`verifyInvoiceSettlementTx` / `parseTusd8TransferLogs`)**: rejects pending (`null`) or reverted (`0x0` / `0`) receipts, decodes ERC-20 `Transfer(address,address,uint256)` logs on `0x456569838f1d43009A91ebA4263147Afd7233483` with exact 6-decimal `BigInt` micro-units, verifies `payee`, optional `payer`, and `amountMicro >= expectedAmountMicro`, and returns canonical `explorer-test.qday.info` links.
  - **End-to-end Vault settlement verification (`verifyVaultSettlementTx` / `verifyVaultSettlementReceipt` / `parseInvoicePaidLogs`)**: verifies confirmed receipts (`status === '0x1'` or `1`) against [AevumInvoiceVault.sol](../contracts/AevumInvoiceVault.sol) by requiring:
    1. An `InvoicePaid(bytes32,bytes32,address,address,uint256,uint256)` log emitted strictly by the deployed `vaultAddress` matching `expectedInvoiceId`, optional `expectedIdempotencyKey`, `expectedPayee`, optional `expectedPayer`, and exact 6-decimal atomic `BigInt` `expectedAmountMicro` (plus computing the deterministic on-chain `receiptHash`).
    2. A paired ERC-20 `Transfer(address,address,uint256)` log emitted by `tUSD8` (`0x456569838f1d43009A91ebA4263147Afd7233483`, or configured `tokenAddress`) in the **same** transaction receipt transferring the **exact** `amountMicro` from the event's `payer` to `payee` (matching `AevumInvoiceVault._transferExact`).
    3. Canonical `explorer-test.qday.info` links for the transaction, deployed vault, and payee.

---

## 4. Verification & Offline Demo Asset Commands

Run from `tracks/bounties/qday_aevum_invoice`:

```sh
# 1. Node unit, concurrency, idempotency, security scan & Phase 2 RPC tests + coverage
OMP_NUM_THREADS=1 node --test --experimental-test-coverage test/*.test.mjs

# 2. Render 4 offline 1280x720 storyboard PNGs + demo_script_120s.md into system temp dir
python -B scripts/render_demo_assets.py --smoke-gallery

# 3. Run Python offline demo generator unit tests
OMP_NUM_THREADS=1 python -B -m unittest discover -s test -p "test_*.py" -v
```

Pass `--out-dir <path>` to `render_demo_assets.py` only when you intentionally want assets written outside the system temp directory.

---

## 5. DoraHacks Track Submission & Demo Day Checklist

- **Target Track**: `Invoice Payments` (`id: 4725`)
- **Submission Cutoff**: **`2026-12-11 16:00 CST`**
- **Top-5 Mandatory Live Video Call Demo Day**: **`2026-12-15 14:00 CST`**

### Pre-Submission Checklist

- [ ] Confirm public repository mirror is clean, passes all Node (`>=60`) and Python (`>=5`) tests, and contains zero credentials or dotenv files.
- [ ] Deploy [AevumInvoiceVault.sol](../contracts/AevumInvoiceVault.sol) from a dedicated testnet wallet (with constructor token `0x456569838f1d43009A91ebA4263147Afd7233483`), verify on `https://explorer-test.qday.info`, and record `[TBD_VAULT_ADDRESS]`, `[TBD_VAULT_DEPLOY_TX_HASH]`, and `[TBD_VAULT_DEPLOY_EXPLORER_URL]`.
- [ ] Execute one end-to-end Vault `tUSD8` invoice settlement (`approve` + `createInvoice` + `payInvoice`), verify the confirmed receipt with `verifyVaultSettlementTx` (proving paired `InvoicePaid` from `[TBD_VAULT_ADDRESS]` and exact `tUSD8` `Transfer` in the same tx), and record `[TBD_VAULT_PAYMENT_TX_HASH]` and `[TBD_VAULT_PAYMENT_EXPLORER_URL]`.
- [ ] If also demonstrating a standalone direct ERC-20 `tUSD8` transfer, verify it with `verifyInvoiceSettlementTx` and record `[TBD_DIRECT_TRANSFER_TX_HASH]` and `[TBD_DIRECT_TRANSFER_EXPLORER_URL]`.
- [ ] Capture `409 ALREADY_PAID` / `IDEMPOTENCY_CONFLICT` proof showing zero duplicate debit on replay.
- [ ] Render the 4 storyboard frames + `demo_script_120s.md`, record the 120-second demo video, and submit on DoraHacks before `2026-12-11 16:00 CST`.
- [ ] Prepare live screen-share environment for the mandatory `2026-12-15 14:00 CST` Top-5 video call Demo Day.

### On-Chain Evidence Placeholders (Populate Only After Human-Signed Testnet Execution)

| Evidence Item | Value / Explorer Link |
| --- | --- |
| Deployed `AevumInvoiceVault` (`44005`) | `[TBD_VAULT_ADDRESS]` |
| Vault Deployment Tx | `[TBD_VAULT_DEPLOY_TX_HASH]` · `[TBD_VAULT_DEPLOY_EXPLORER_URL]` |
| End-to-End Vault Settlement Tx (`InvoicePaid` + `Transfer`) | `[TBD_VAULT_PAYMENT_TX_HASH]` · `[TBD_VAULT_PAYMENT_EXPLORER_URL]` |
| Optional Direct `tUSD8` Transfer Tx | `[TBD_DIRECT_TRANSFER_TX_HASH]` · `[TBD_DIRECT_TRANSFER_EXPLORER_URL]` |
