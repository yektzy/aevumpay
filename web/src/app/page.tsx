"use client";

import { links, TUSD8_ADDRESS } from "@aevum-kit/aevum";
import Link from "next/link";
import { useNetwork } from "@/lib/network";
import { short } from "@/lib/order";

const STEPS = [
  {
    n: 1,
    title: "Create an invoice",
    text: "Enter an amount in tUSD8, a description, and an optional due date. Your wallet writes the invoice to InvoicePay — the amount lives on-chain, not in a database.",
  },
  {
    n: 2,
    title: "Share the pay link",
    text: "Every invoice gets a short link like /pay/0x… — send it to your customer by chat, email, or QR code. The id is random and unguessable.",
  },
  {
    n: 3,
    title: "Get paid, standard or gasless",
    text: "The payer approves the exact invoice amount and pays, or signs once (EIP-3009) and a relayer submits it — no gas needed from the payer.",
  },
  {
    n: 4,
    title: "Receipt, verified on-chain",
    text: "A Paid event is the receipt. AevumPay only calls an invoice paid when the payment amount equals the invoice amount — never on a flag alone.",
  },
];

export default function HomePage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const invoicePayAddress = net.invoicePay;

  return (
    <main className="shell">
      <section className="page-head">
        <div>
          <p className="eyebrow">Invoice payments · tUSD8 · QDay Aevum testnet</p>
          <h1>Get paid in tUSD8, one invoice at a time.</h1>
          <p className="lede">
            AevumPay turns a payment into an invoice: create it, share the link, and get paid — standard or gasless. The amount is enforced
            on-chain, so a payment for the wrong amount can never mark an invoice as paid.
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginTop: 24 }}>
            <Link href="/invoices" className="btn big">
              Create an invoice
            </Link>
            <Link href="/docs" className="btn secondary big">
              How it works
            </Link>
          </div>
        </div>
        <div className="card" style={{ minWidth: 280 }}>
          <h2>Live on {appChain.name}</h2>
          <p className="sub">Chain {appChain.id} · tUSD8 · 6 decimals</p>
          <dl className="kv">
            <dt>InvoicePay</dt>
            <dd>{invoicePayAddress ? short(invoicePayAddress) : "not deployed"}</dd>
            <dt>tUSD8</dt>
            <dd>{short(TUSD8_ADDRESS)}</dd>
            <dt>Explorer</dt>
            <dd>{net.hasExplorer ? links.explorer.replace("https://", "") : "none (local chain)"}</dd>
          </dl>
          {!invoicePayAddress && (
            <p className="fine" style={{ marginTop: 12 }}>
              Deploy InvoicePay with <code>make deploy-aevum</code> (or <code>make deploy-fork</code> / <code>make deploy-local</code>), then
              set <code>NEXT_PUBLIC_INVOICEPAY_{net.key.toUpperCase()}</code> in <code>web/.env.local</code>.
            </p>
          )}
        </div>
      </section>

      <section aria-label="How it works">
        <h2 style={{ fontSize: 26, marginBottom: 16 }}>How it works</h2>
        <div className="grid-2">
          {STEPS.map((s) => (
            <div key={s.n} className="card">
              <div className="check-top" style={{ alignItems: "center" }}>
                <h2>
                  {s.n}. {s.title}
                </h2>
              </div>
              <p className="sub" style={{ marginTop: 8, marginBottom: 0 }}>
                {s.text}
              </p>
            </div>
          ))}
        </div>
      </section>

      <section className="card info">
        <h2>Testnet only — no real money</h2>
        <p className="sub" style={{ marginBottom: 0 }}>
          AevumPay runs on QDay Aevum testnet with test tUSD8. Get test tokens from the QDay Discord faucet (1 tQDAY + 5 tUSD8) or the web
          faucet — see <Link href="/docs#tokens">Docs › Get test tokens</Link>. Never send real assets to a testnet address.
        </p>
      </section>
    </main>
  );
}
