#!/usr/bin/env python3
"""Offline DoraHacks demo gallery and 120-second script generator for Aevum Invoice Vault.

Generates four crisp 1280x720 PNG storyboard frames and `demo_script_120s.md` using only
the Python standard library and Pillow. By default writes to `tempfile.gettempdir()`,
writing to another directory only when `--out-dir` is explicitly provided.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import json
import os
from pathlib import Path
import tempfile
from PIL import Image, ImageDraw, ImageFont

WIDTH = 1280
HEIGHT = 720

BG_COLOR = (11, 16, 27)
CARD_BG = (19, 27, 45)
CARD_BORDER = (45, 62, 95)
ACCENT_BLUE = (56, 189, 248)
ACCENT_GREEN = (34, 197, 94)
ACCENT_AMBER = (245, 158, 11)
ACCENT_RED = (239, 68, 68)
ACCENT_PURPLE = (167, 139, 250)
TEXT_PRIMARY = (241, 245, 249)
TEXT_MUTED = (148, 163, 184)
CODE_BG = (10, 14, 23)


@dataclass(frozen=True)
class FrameSpec:
    filename: str
    step_label: str
    title: str
    subtitle: str
    accent: tuple[int, int, int]
    badge: str
    left_heading: str
    left_lines: tuple[str, ...]
    right_heading: str
    right_lines: tuple[str, ...]
    footer_note: str


FRAMES: tuple[FrameSpec, ...] = (
    FrameSpec(
        filename="gallery_01_problem_architecture.png",
        step_label="FRAME 01 / 04  ·  00:00 - 00:30",
        title="Problem & Architecture: Idempotent Invoice Settlement",
        subtitle="QDay Aevum Builder Challenge #1  ·  Track: Invoice Payments (ID 4725)",
        accent=ACCENT_BLUE,
        badge="CHAIN 44005 (0xabe5)",
        left_heading="WHY INVOICE PAYMENTS BREAK",
        left_lines=(
            "1. Misdirected payouts: lookalike merchant names",
            "   trick payers into signing wrong-payee transfers.",
            "2. Double-spend retries: network timeouts trigger",
            "   duplicate wallets submissions for the same bill.",
            "3. Float rounding bugs: JS numbers corrupt 6-dec",
            "   tUSD8 micro-units above MAX_SAFE_INTEGER.",
        ),
        right_heading="AEVUM INVOICE VAULT ARCHITECTURE",
        right_lines=(
            "Browser UI (Zero CDN / Zero innerHTML)",
            "   -> CoP Registry + Serial Key/Invoice Queues",
            "   -> BigInt 6-Decimal Micro-Unit Engine (tUSD8)",
            "   -> EIP-1193 Client Wallet Calldata Builder",
            "   -> AevumInvoiceVault.sol (Checks-Effects-Int.)",
            "   -> Read-Only JSON-RPC Receipt Verifier",
        ),
        footer_note="Zero npm runtime deps  |  Solidity ^0.8.24 + Node ESM >= 20  |  Exact balanceDelta == amount",
    ),
    FrameSpec(
        filename="gallery_02_cop_zero_secret.png",
        step_label="FRAME 02 / 04  ·  00:30 - 01:00",
        title="Confirmation of Payee (CoP) + Zero-Secret Design",
        subtitle="Block lookalike merchants before wallet signing; zero server private keys",
        accent=ACCENT_AMBER,
        badge="ZERO SERVER KEYS",
        left_heading="CONFIRMATION OF PAYEE GATE",
        left_lines=(
            "Payee Address: 0x5aAe...BeAed (EIP-55 Verified)",
            "Claimed Name:  'Northstar Studios' (Lookalike)",
            "Result:        NAME_MISMATCH (422 PAYEE_NOT_CONFIRMED)",
            "Action:        Pay stays LOCKED; ledger untouched.",
            "",
            "Corrected:     'Northstar Studio' / 'Northstar Design'",
            "Result:        EXACT_MATCH -> Unlocks tUSD8 payment.",
        ),
        right_heading="CLIENT-SIDE SIGNING BOUNDARY",
        right_lines=(
            "Server Role:   CoP registry, invoice state, replay cache,",
            "               and read-only RPC receipt verification.",
            "Wallet Role:   EIP-3085 wallet_addEthereumChain (44005)",
            "               + user-signed approve() & payInvoice().",
            "Hard Security: Zero private keys, zero mnemonics,",
            "               zero server-side signing or dotenv files.",
        ),
        footer_note="CSP: default-src 'none' + SHA-256 script/style hashes  |  Static secret scan enforced",
    ),
    FrameSpec(
        filename="gallery_03_idempotency_409.png",
        step_label="FRAME 03 / 04  ·  01:00 - 01:30",
        title="Anti-Double-Pay Idempotency + 409 ALREADY_PAID",
        subtitle="Safe retry returns original receipt with 0 debit; tampered/new keys return 409",
        accent=ACCENT_GREEN,
        badge="ZERO DOUBLE DEBIT",
        left_heading="CONCURRENT LOCKS & REPLAY PROOF",
        left_lines=(
            "Initial Pay:    Idempotency-Key: payment-1",
            "                HTTP 200 | idempotentReplay: false",
            "                chargedMicroUsd8: 125450000 (125.45 tUSD8)",
            "Same-Key Retry: Idempotency-Key: payment-1",
            "                HTTP 200 | idempotentReplay: true",
            "                chargedMicroUsd8: 0 (Same txHash replayed)",
        ),
        right_heading="ON-CHAIN & HTTP 409 CONFLICT GUARDS",
        right_lines=(
            "Tampered Payload + Same Key -> 409 IDEMPOTENCY_CONFLICT",
            "Fresh Key on Paid Invoice   -> 409 ALREADY_PAID",
            "Dual-Tab Race Condition     -> Adopts authoritative",
            "                               receipt & clears stale key",
            "Solidity Guard: usedIdempotencyKeys[key] == true",
            "                & invoice.status == Status.PAID",
        ),
        footer_note="Payer balance: 2500.000000 -> 2374.550000 tUSD8  |  Single InvoicePaid audit log row",
    ),
    FrameSpec(
        filename="gallery_04_aevum_explorer_verify.png",
        step_label="FRAME 04 / 04  ·  01:30 - 02:00",
        title="Aevum 44005 tUSD8 Read-Only RPC & Explorer Verification",
        subtitle="Strict chainId 0xabe5 check, BigInt Transfer log decoding & explorer-test links",
        accent=ACCENT_PURPLE,
        badge="READ-ONLY JSON-RPC",
        left_heading="VERIFIED AEVUM TESTNET PARAMETERS",
        left_lines=(
            "Chain ID:      44005 (0xabe5) | Gas: tQDAY (18 dec)",
            "RPC Endpoint:  https://rpc-test.qday.info",
            "Explorer:      https://explorer-test.qday.info",
            "tUSD8 Token:   0x456569838f1d43009A91ebA4263147Afd7233483",
            "Token Decimals:6 (BigInt micro-units, zero float math)",
            "Read Methods:  eth_chainId, eth_getTransactionReceipt",
        ),
        right_heading="RECEIPT & EXPLORER VERIFICATION OUTPUT",
        right_lines=(
            "1. assertAevumChainId() -> rejects any chain != 0xabe5",
            "2. Receipt status == '0x1' (rejects null / '0x0' revert)",
            "3. Decode Transfer(address,address,uint256) on tUSD8:",
            "   to == payee, optional from == payer, amount >= due",
            "4. Output: verified: true | formattedAmount: 125.450000",
            "   explorerTxUrl -> https://explorer-test.qday.info/tx/..",
        ),
        footer_note="DoraHacks Cutoff: 2026-12-11 16:00 CST  |  Top-5 Live Video Demo Day: 2026-12-15 14:00 CST",
    ),
)

DEMO_SCRIPT_MD = """# Aevum Invoice Vault — 120-Second DoraHacks Demo Script

- **Track**: Invoice Payments (`id: 4725`) — QDay Aevum Builder Challenge #1
- **Network**: QDay Aevum Testnet (`chainId: 44005` / `0xabe5`, gas `tQDAY`, token `tUSD8` 6 decimals)
- **Submission Cutoff**: `2026-12-11 16:00 CST`
- **Top-5 Live Video Call Demo Day**: `2026-12-15 14:00 CST`

---

## Scene 1 (00:00 – 00:30) — Problem & Architecture (`gallery_01_problem_architecture.png`)
- **Visual**: Architecture diagram & local workbench overview.
- **Narration**:
  > Invoice payments on-chain fail in two common ways: payers misdirect funds to lookalike merchant names, and network retries double-charge the same invoice. Aevum Invoice Vault solves both with zero external npm dependencies—combining a Confirmation of Payee registry, strict six-decimal BigInt micro-unit accounting for `tUSD8`, an idempotent Solidity vault (`AevumInvoiceVault.sol`), and a read-only JSON-RPC settlement verifier for QDay Aevum (`chainId 44005`).

## Scene 2 (00:30 – 01:00) — Confirmation of Payee + Zero-Secret Design (`gallery_02_cop_zero_secret.png`)
- **Visual**: CoP mismatch warning (`Northstar Studios` -> blocked) followed by exact match (`Northstar Studio` / `Northstar Design`), plus EIP-3085 wallet request panel.
- **Narration**:
  > Before any wallet prompt opens, the payer verifies the merchant name. Typing a lookalike like `Northstar Studios` triggers `NAME_MISMATCH` and keeps settlement locked. Confirming `Northstar Studio` or its alias unlocks payment. All signing happens strictly client-side in the user's browser wallet—the server holds zero private keys, zero mnemonics, and zero environment secret files.

## Scene 3 (01:00 – 01:30) — Anti-Double-Pay Idempotency + `409 ALREADY_PAID` (`gallery_03_idempotency_409.png`)
- **Visual**: First `tUSD8` settlement debiting `125.450000 tUSD8`, same-key retry showing `0.000000 tUSD8` debit with identical `txHash`, and `409 ALREADY_PAID` / `409 IDEMPOTENCY_CONFLICT` protection.
- **Narration**:
  > Paying `125.450000 tUSD8` with `Idempotency-Key: payment-1` reduces the payer balance once from `2500.000000` to `2374.550000 tUSD8` and emits one `InvoicePaid` receipt. Clicking Retry Same Payment returns `idempotentReplay: true` with a `0.000000` debit and the exact same transaction hash. Reusing that key on a tampered payload or sending a fresh key to a settled invoice returns HTTP `409`, and a second browser tab cleanly adopts the authoritative receipt.

## Scene 4 (01:30 – 02:00) — Aevum `44005` `tUSD8` Explorer Verification (`gallery_04_aevum_explorer_verify.png`)
- **Visual**: Read-only RPC verifier output (`eth_chainId == 0xabe5`, `tUSD8` `Transfer` log decoding, and `explorer-test.qday.info` links).
- **Narration**:
  > Finally, Phase 2 adds a strictly read-only JSON-RPC verifier pinned to QDay Aevum `44005` (`0xabe5`). It calls `eth_chainId` and `eth_getTransactionReceipt`, rejects pending or reverted transactions, decodes ERC-20 `Transfer` logs from the verified `tUSD8` contract (`0x456569838f1d43009A91ebA4263147Afd7233483`) using exact six-decimal `BigInt` math, and generates direct `explorer-test.qday.info` transaction and payee audit links.
"""


def _load_font(filename: str, size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    system_root = os.environ.get("SystemRoot", "")
    if system_root:
        candidate = Path(system_root) / "Fonts" / filename
        if candidate.is_file():
            try:
                return ImageFont.truetype(str(candidate), size=size)
            except OSError:
                pass
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def render_frame(spec: FrameSpec, out_path: Path) -> Path:
    img = Image.new("RGB", (WIDTH, HEIGHT), BG_COLOR)
    draw = ImageDraw.Draw(img)

    font_step = _load_font("consolab.ttf", 16)
    font_title = _load_font("segoeuib.ttf", 30)
    font_sub = _load_font("segoeui.ttf", 18)
    font_badge = _load_font("consolab.ttf", 16)
    font_heading = _load_font("segoeuib.ttf", 16)
    font_body = _load_font("consola.ttf", 14)
    font_footer = _load_font("segoeui.ttf", 15)

    # Top accent strip
    draw.rectangle([0, 0, WIDTH, 6], fill=spec.accent)

    # Header section
    draw.text((48, 28), spec.step_label, font=font_step, fill=spec.accent)
    draw.text((48, 56), spec.title, font=font_title, fill=TEXT_PRIMARY)
    draw.text((48, 98), spec.subtitle, font=font_sub, fill=TEXT_MUTED)

    # Top-right status badge
    badge_w = 240
    badge_h = 38
    badge_x1 = WIDTH - 48 - badge_w
    badge_y1 = 36
    draw.rounded_rectangle(
        [badge_x1, badge_y1, badge_x1 + badge_w, badge_y1 + badge_h],
        radius=8,
        fill=CARD_BG,
        outline=spec.accent,
        width=2,
    )
    bbox = draw.textbbox((0, 0), spec.badge, font=font_badge)
    tw = bbox[2] - bbox[0]
    th = bbox[3] - bbox[1]
    draw.text(
        (badge_x1 + (badge_w - tw) // 2, badge_y1 + (badge_h - th) // 2 - 2),
        spec.badge,
        font=font_badge,
        fill=spec.accent,
    )

    # Two side-by-side panels
    panel_top = 152
    panel_bottom = 632
    left_box = [48, panel_top, 620, panel_bottom]
    right_box = [660, panel_top, WIDTH - 48, panel_bottom]

    for box, heading, lines in (
        (left_box, spec.left_heading, spec.left_lines),
        (right_box, spec.right_heading, spec.right_lines),
    ):
        draw.rounded_rectangle(box, radius=14, fill=CARD_BG, outline=CARD_BORDER, width=2)
        draw.text((box[0] + 24, box[1] + 22), heading, font=font_heading, fill=spec.accent)
        draw.line([(box[0] + 24, box[1] + 52), (box[2] - 24, box[1] + 52)], fill=CARD_BORDER, width=1)

        code_box = [box[0] + 20, box[1] + 68, box[2] - 20, box[3] - 20]
        draw.rounded_rectangle(code_box, radius=10, fill=CODE_BG, outline=(30, 41, 59), width=1)

        y = code_box[1] + 22
        for line in lines:
            draw.text((code_box[0] + 18, y), line, font=font_body, fill=TEXT_PRIMARY)
            y += 42

    # Footer bar
    footer_box = [48, 650, WIDTH - 48, 694]
    draw.rounded_rectangle(footer_box, radius=8, fill=CARD_BG, outline=CARD_BORDER, width=1)
    draw.text((68, 662), spec.footer_note, font=font_footer, fill=TEXT_MUTED)

    img.save(out_path, format="PNG")
    return out_path


def generate_smoke_gallery(out_dir: Path) -> dict[str, object]:
    out_dir.mkdir(parents=True, exist_ok=True)
    rendered_files: list[str] = []
    for spec in FRAMES:
        target = out_dir / spec.filename
        render_frame(spec, target)
        rendered_files.append(str(target))

    script_path = out_dir / "demo_script_120s.md"
    script_path.write_text(DEMO_SCRIPT_MD, encoding="utf-8")

    return {
        "outDir": str(out_dir),
        "frames": rendered_files,
        "script": str(script_path),
        "width": WIDTH,
        "height": HEIGHT,
    }


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Generate offline 1280x720 DoraHacks demo gallery PNGs and 120s script."
    )
    parser.add_argument(
        "--smoke-gallery",
        action="store_true",
        help="Render the 4 storyboard gallery PNG frames and demo_script_120s.md.",
    )
    parser.add_argument(
        "--out-dir",
        default=tempfile.gettempdir(),
        help="Output directory (defaults to tempfile.gettempdir()).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if not args.smoke_gallery:
        parser.error("Specify --smoke-gallery to render offline demo assets.")
    summary = generate_smoke_gallery(Path(args.out_dir))
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
