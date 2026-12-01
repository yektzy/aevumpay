# AevumPay — Invoice payments in tUSD8 on QDay Aevum

**Aevum Builder Challenge #1 — QDay (DoraHacks). Track: Invoice Payments, with a Native AI Assistants demo.**

Merchants create invoices in tUSD8 and share a payment link. Customers pay through the link — standard (approve + pay) or gasless (one EIP-3009 signature, the app's relayer submits it). An AI agent can read an invoice from the chain and pay it on its own, with no browser. Every receipt is verified on-chain: a payment only counts when the recorded amount equals the invoice amount.

> Built on the [Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit) (MIT, PQA Labs). See [Credits](#credits).

## Status

| Item | State |
|---|---|
| Contracts (`InvoicePay.sol`) | Built, 27 unit tests + 5 fork tests green (real tUSD8) |
| Web app (Next.js) | Invoice create / pay / receipt / dashboard + gasless relayer |
| AI agent script | `examples/src/pay-invoice-gasless.ts` — reads an invoice, pays gaslessly, verifies settlement |
| Local fork E2E | ✅ Verified 1 Dec 2026 (see [Verified on the fork](#verified-on-the-fork)) |
| Aevum testnet deploy | ✅ Deployed 1 Dec 2026 (see [Deployed on Aevum testnet](#deployed-on-aevum-testnet-chain-44005)) |
| Live demo URL + video | ⏳ Phase 2 |
| DoraHacks submission | ⏳ Before 11 Dec 2026, 15:00 WIB |

## How it works

```mermaid
flowchart LR
    M[Merchant] -->|createInvoice\namount, due date| C[InvoicePay\non Aevum]
    M -->|shares link| P[Customer]
    P -->|Standard:\napprove + pay| C
    P -->|Gasless:\nsigns EIP-3009| R[Relayer]
    R -->|payWithAuthorization| C
    A[AI agent] -->|reads invoice,\nsigns, submits| C
    C -->|Paid event| D[Receipt + dashboard\namount verified]
```

1. **Merchant creates an invoice** — amount in tUSD8, description, optional due date. The app generates an unguessable 32-byte invoice id and calls `InvoicePay.createInvoice`. The invoice (merchant, amount, due date, description hash) lives on-chain.
2. **Merchant shares the pay link** — `/pay/<invoiceId>?desc=…&amount=…&due=…`. The URL parameters are display-only; the chain is authoritative.
3. **Customer pays**, two ways:
   - **Standard**: approve the exact invoice amount, then `pay(invoiceId)`.
   - **Gasless**: sign one EIP-3009 `ReceiveWithAuthorization` (free, off-chain); the app's relayer submits `payWithAuthorization` and pays the gas. The buyer needs no tQDAY.
4. **Receipt + dashboard** — the receipt page and the merchant dashboard read `paymentOf` and `invoiceOf` and only show *paid* when `isFullyPaid` is true: the payment exists **and** its amount equals the invoice amount.

### Why the price lives on-chain

The starter kit's `Checkout` lets anyone pay any order with any amount (`pay(orderId, 1)` marks it paid for 0.000001 tUSD8), so the app had to check amounts itself. `InvoicePay` fixes this at the contract level: `pay` takes **no amount argument** — it always pulls exactly `invoice.amount` from the payer to the invoice's merchant. A dust payment or a front-run cannot mark an invoice as paid, by construction. The app still verifies the amount before showing a receipt (`isFullyPaid`), because checking the amount is the rule, not the exception.

Other safety properties:

- **Unguessable invoice ids** — random 32 bytes; sequential ids could be claimed in advance.
- **Per-invoice merchant** — each invoice names its own merchant at creation (no fixed merchant at deploy time).
- **Expiry** — `dueAt` (0 = no expiry); paying an expired invoice reverts.
- **One payment per invoice** — a second payment reverts with `AlreadyPaid`.
- **Signature bound to the invoice** — the EIP-3009 nonce is `keccak256(InvoicePay, invoiceId)`, so a signature cannot be replayed onto another invoice, and `receiveWithAuthorization` (not `transferWithAuthorization`) means only `InvoicePay` can pull the funds.
- **Relayer rails (kept from the starter kit)** — only `payWithAuthorization` on our own `InvoicePay`, only the exact on-chain invoice amount, skips already-paid / in-flight invoices, simulates before sending, refuses anvil's public keys on a real network, 1-hour signature window, per-IP / per-payer rate limits, daily cap.

## Contracts

| Contract | Purpose |
|---|---|
| `contracts/src/InvoicePay.sol` | AevumPay: invoices + exact-amount payments (standard + gasless) |
| `contracts/src/Checkout.sol` | Starter kit demo checkout (still deployed by the script; the app no longer uses it) |
| `contracts/src/mocks/MockUSD8.sol` | Local tUSD8 stand-in for `make anvil` only |

Network: QDay Aevum testnet, chain `44005`, RPC `https://rpc-test.qday.info` (HTTPS only, no WebSocket), EVM **Shanghai** (`evm_version = "shanghai"` — never Cancun), legacy (type 0) transactions, tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals, EIP-2612 + EIP-3009, EIP-712 domain `tUSD8` v2). `eth_getLogs` is limited to 1,000 blocks — the app reads events with `getLogsChunked`. Contract verification on the explorer is not working yet, so addresses + the exact commit are listed here instead of a verification link.

### Deployed addresses

| Network | InvoicePay | Checkout | Token |
|---|---|---|---|
| Local fork (chain 440050) | `0xD3FF9Cc70A7ba3b193374c16b6668e75E2E661ef` | `0x1DFaF73CdCB71ea26995C1ee7628e7b106b1f8bF` | real tUSD8 |
| Aevum testnet (44005) | `0x90498075c0FFD10Ff94558b138962310fF43F6a6` | `0x58844225805aA4C5eB0c4c8670b43cb4E69E9BcF` | `0x456569838f1d43009A91ebA4263147Afd7233483` |

## Deployed on Aevum testnet (chain 44005)

Deployed 1 Dec 2026 from a test-only deployer wallet funded by the QDay Discord faucet (1 tQDAY + 5 tUSD8).

| Item | Address / hash |
|---|---|
| Checkout | [`0x58844225805aA4C5eB0c4c8670b43cb4E69E9BcF`](https://explorer-test.qday.info/address/0x58844225805aA4C5eB0c4c8670b43cb4E69E9BcF) |
| Checkout deploy tx | `0x5f603abeb648c662ca2651507ec722e88ce59c33e1dfa649939c95c40b011028` |
| InvoicePay | [`0x90498075c0FFD10Ff94558b138962310fF43F6a6`](https://explorer-test.qday.info/address/0x90498075c0FFD10Ff94558b138962310fF43F6a6) |
| InvoicePay deploy tx | `0x5ef89c2c5531ca4e0ba01377f5bfc6595b59e6f9947ff99466a2420c1a3ae946` |
| tUSD8 (6 decimals) | `0x456569838f1d43009A91ebA4263147Afd7233483` |

Payment proofs on testnet (both `isFullyPaid` true):

| Test | Result |
|---|---|
| Invoice 0.50 tUSD8, paid standard (approve + pay) | ✅ pay tx `0xab0940458503610f1310b0dbfb974ec8fdd6bed7b58738399f409b3009d9546e` |
| Invoice 0.25 tUSD8, paid gasless via the AI agent | ✅ tx `0x5ee9ba487aea900b55d695b8a0d6713bd093e5c6b3f40799252c4a5f4d1f8027` |

Note: explorer contract verification is not working yet (per QDay docs), so addresses and the exact commit are listed here instead of verification links.

## Quickstart (local fork, no funds needed)

```bash
git clone --recursive <this-repo>
cd aevumpay
make install          # Solidity libs + JS packages
make check            # build, Shanghai opcode check, unit tests, fork tests, typecheck
```

Run the whole app against a local copy of Aevum, with the real tUSD8:

```bash
# terminal 1: local copy of Aevum testnet on 127.0.0.1:8555 (chain 440050)
make fork

# terminal 2: deploy + test money
make deploy-fork                      # prints the Checkout + InvoicePay addresses
make deal TO=<your wallet address>    # 100 tUSD8 + 10 tQDAY, on the fork only

cp web/.env.example web/.env.local
#   NEXT_PUBLIC_NETWORKS=fork
#   NEXT_PUBLIC_INVOICEPAY_FORK=<address from deploy-fork>
#   NEXT_PUBLIC_DEPLOY_BLOCK_FORK=<deploy block>
#   RELAYER_PRIVATE_KEY=<a test key>   (optional: enables gasless mode)
make dev                              # http://localhost:3000
```

Use the **Local fork / Aevum testnet** switcher in the app's header. The fork has its own chain ID (440050) so signatures made there can't be replayed on the real testnet.

Deploying to Aevum testnet (phase 2):

```bash
cast wallet import aevum-deployer --interactive   # paste the key of a TEST wallet
cast wallet address --account aevum-deployer      # fund it from the Discord faucet
make deploy-aevum ACCOUNT=aevum-deployer
```

Then set `NEXT_PUBLIC_INVOICEPAY_AEVUM` in `web/.env.local` and add `aevum` to `NEXT_PUBLIC_NETWORKS`. Get test tokens: QDay Discord (`/faucet`, 1 tQDAY + 5 tUSD8, no mainnet balance needed) or the [web faucet](https://faucet.qday.info) (requires ~0.0001 ETH or 1 USDT/USDC on Ethereum mainnet — see its FAQ).

## The AI agent (Native AI Assistants)

`examples/src/pay-invoice-gasless.ts` — an agent that pays an invoice with no browser:

```bash
cp examples/.env.example examples/.env
#   RPC_URL=http://127.0.0.1:8555        (or https://rpc-test.qday.info)
#   INVOICEPAY_ADDRESS=<deployed address>
#   INVOICE_ID=<invoice to pay>
#   BUYER_KEY=<test key that holds tUSD8>
#   RELAYER_KEY=<test key with a little tQDAY>   (or RELAY_URL=http://localhost:3000/api/relay)
INVOICE_ID=0x… pnpm example pay-invoice-gasless
```

The agent reads the invoice from the chain, checks it is unpaid and unexpired, signs the EIP-3009 authorization, submits it (via the app's relayer or directly), then verifies the settlement: `isFullyPaid` must be true **and** the recorded payment amount must equal the invoice amount. It never trusts `isPaid` alone. The amount is never taken from an argument — it always comes from the chain.

## Project layout

```
contracts/            Foundry project (evm_version shanghai, solc 0.8.24)
  src/InvoicePay.sol  AevumPay: invoices + exact-amount payments
  src/Checkout.sol    starter kit demo checkout (kept for reference)
  test/               unit tests (MockUSD8) + test/fork (real tUSD8 on a fork)
  script/Deploy.s.sol deploys Checkout + InvoicePay
packages/aevum/       chain config, ABIs (checkoutAbi, invoicePayAbi), EIP-3009 helpers, getLogsChunked
web/                  Next.js app (wagmi + RainbowKit)
  src/app/invoices/   create an invoice + merchant dashboard
  src/app/pay/[id]/   pay (standard / gasless) + on-chain receipt
  src/app/receipts/   look up any invoice receipt
  src/app/activity/   Paid events, read in 1,000-block chunks
  src/app/api/relay/  gasless relayer (server-side, rails intact)
examples/             runnable TypeScript scripts (agent demo, setup check, read payments)
```

## Tests

```bash
make build            # compile + Shanghai opcode check (4 bytecode blobs)
make test             # unit tests, no network — 27 tests (11 Checkout + 16 InvoicePay)
make test-fork        # against the real tUSD8 on a local fork — 5 tests
make check            # everything above + typecheck
```

## Verified on the fork

Local fork of Aevum (chain 440050), 1 Dec 2026, `InvoicePay 0xD3FF9Cc70A7ba3b193374c16b6668e75E2E661ef`:

| Step | Result |
|---|---|
| Merchant creates invoice #1 — 12.50 tUSD8 | ✅ `InvoiceCreated`, amount 12,500,000 base units |
| Buyer pays #1 (standard: approve + pay) | ✅ `paymentOf` = buyer, 12.50 tUSD8; `isFullyPaid` = true; merchant balance 112.50 tUSD8 |
| Merchant creates invoice #2 — 3.25 tUSD8 | ✅ |
| AI agent pays #2 gaslessly (sign + relayer submits) | ✅ tx `0xd055f2a0d0c4b857f35747f087ecb8dac881343d9405a8d7546d17438475eb2c`, block 4607068, "Settlement verified" |
| `isFullyPaid` #2 + `Paid` events | ✅ true; `Paid` events for both invoices on-chain |

## Credits

- Based on the [Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit) (MIT, © 2026 PQA Labs). The kit's `Checkout.sol`, relayer rails, `getLogsChunked`, and EIP-3009 helpers are reused; `InvoicePay.sol`, the invoice UI, and the agent demo are new work for this challenge.
- Third-party licenses are listed in [NOTICE.md](NOTICE.md). This repo is MIT licensed — see [LICENSE](LICENSE).

## Submitting

Judges: contract addresses + the exact commit are listed above (see [Deployed on Aevum testnet](#deployed-on-aevum-testnet-chain-44005)). The receipt page and the Activity page show transaction hashes for every payment. Demo video: TBD (phase 2).
