# Aevum Invoice Vault

Idempotent `tUSD8` invoice settlement workbench, Confirmation of Payee (CoP) registry, Solidity vault contract (`AevumInvoiceVault.sol`), EIP-1193 browser-wallet bridge, and read-only JSON-RPC receipt verifier for **QDay Aevum Testnet (`chainId: 44005` / `0xabe5`)**.

Submitted to **DoraHacks Aevum Builder Challenge #1 — Track: Invoice Payments (`4725`)**.

## Architecture & Source Layout

- [`tracks/bounties/qday_aevum_invoice/`](tracks/bounties/qday_aevum_invoice/README.md) — Core invoice engine (`BigInt` 6-decimal `tUSD8` accounting, serial idempotency queues, CoP verification), zero-CDN web workbench, `AevumInvoiceVault.sol`, Phase 2 testnet guide, and read-only RPC receipt verifier.
- [`tracks/bounties/qday_aevum_deploy/`](tracks/bounties/qday_aevum_deploy/Dockerfile) — Standalone EIP-1193 wallet bridge (`walletBridge.mjs`), non-root Node 22 Alpine container definition (`Dockerfile`), deterministic public bundle builder (`build_public_bundle.mjs`), and tests.
- [`tracks/bounties/qday_aevum_invoice/docs/PHASE2_TESTNET_GUIDE.md`](tracks/bounties/qday_aevum_invoice/docs/PHASE2_TESTNET_GUIDE.md) — Verified chain `44005` endpoints, `tQDAY` / `tUSD8` setup, client-side signing boundaries, and `verifyVaultSettlementTx` audit instructions.
- [`bundle_manifest.json`](bundle_manifest.json) — Deterministic manifest anchoring all 23 source files to commit `5095041665557532d98a25dabb01dea28a3d4e16`.

## Quick Start (Zero External Runtime Dependencies)

Requires **Node.js `>= 20`**. Runs strictly as an offline simulation workbench with zero server-side private keys or secrets.

```sh
cd tracks/bounties/qday_aevum_invoice
npm start
# Open http://127.0.0.1:3000
```

## Verification Suites (`114/114` Offline Tests)

From repository root:

```sh
node --test tracks/bounties/qday_aevum_invoice/test/invoiceEngine.test.mjs
node --test tracks/bounties/qday_aevum_invoice/test/testnetRpc.test.mjs
node --test tracks/bounties/qday_aevum_deploy/test/walletBridgeAndBundle.test.mjs
python -B -m unittest discover -s tracks/bounties/qday_aevum_invoice/test -p "test_demo_assets.py" -v
```

## Container Deployment (Non-Root Simulation Workbench)

```sh
docker buildx build --load -t aevum-demo --build-context invoice=tracks/bounties/qday_aevum_invoice tracks/bounties/qday_aevum_deploy
docker run --rm -p 127.0.0.1:8788:8788 aevum-demo
curl --fail http://127.0.0.1:8788/health
```

## License

MIT — see [`LICENSE`](LICENSE) and [`THIRD_PARTY_LICENSES.md`](tracks/bounties/qday_aevum_deploy/THIRD_PARTY_LICENSES.md).
