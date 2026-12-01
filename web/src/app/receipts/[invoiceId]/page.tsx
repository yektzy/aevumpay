"use client";

import { addressUrl, invoicePayAbi, txUrl } from "@aevum-kit/aevum";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { formatUnits, isHash, parseEventLogs, type Hex } from "viem";
import { useReadContract, useTransactionReceipt } from "wagmi";
import { useToken } from "@/components/useToken";
import { networkByChainId } from "@/lib/env";
import { shortInvoiceId } from "@/lib/invoice";
import { useNetwork } from "@/lib/network";

const ZERO = "0x0000000000000000000000000000000000000000";

function ReceiptPageInner() {
  const { net: appNet } = useNetwork();
  const params = useParams<{ invoiceId: string }>();
  const search = useSearchParams();
  // Receipt links carry their chain, so they still work after you switch networks.
  const net = networkByChainId(Number(search.get("chain"))) ?? appNet;
  const appChain = net.chain;
  const invoicePayAddress = net.invoicePay;
  const hasExplorer = net.hasExplorer;
  const invoiceId = params.invoiceId;
  const rawTx = search.get("tx");
  // Anything else in ?tx= is ignored, never shown: a receipt must not display text from the URL.
  const tx = rawTx && isHash(rawTx) ? rawTx : undefined;
  const validInvoice = /^0x[0-9a-fA-F]{64}$/.test(invoiceId ?? "");
  const token = useToken();

  const invoice = useReadContract({
    address: invoicePayAddress,
    abi: invoicePayAbi,
    functionName: "invoiceOf",
    args: validInvoice ? [invoiceId as Hex] : undefined,
    chainId: appChain.id,
    query: { enabled: validInvoice && Boolean(invoicePayAddress) },
  });
  const payment = useReadContract({
    address: invoicePayAddress,
    abi: invoicePayAbi,
    functionName: "paymentOf",
    args: validInvoice ? [invoiceId as Hex] : undefined,
    chainId: appChain.id,
    query: { enabled: validInvoice && Boolean(invoicePayAddress) },
  });
  const fullyPaidQuery = useReadContract({
    address: invoicePayAddress,
    abi: invoicePayAbi,
    functionName: "isFullyPaid",
    args: validInvoice ? [invoiceId as Hex] : undefined,
    chainId: appChain.id,
    query: { enabled: validInvoice && Boolean(invoicePayAddress) },
  });
  const receipt = useTransactionReceipt({ hash: tx, chainId: appChain.id, query: { enabled: Boolean(tx) } });

  if (!validInvoice) {
    return (
      <main className="shell">
        <h1>Receipt not found</h1>
        <p className="lede">That invoice id isn&apos;t valid. Invoice ids are 32-byte hex values (0x + 64 characters).</p>
      </main>
    );
  }

  const inv = invoice.data;
  const p = payment.data;
  const exists = Boolean(inv && inv.merchant !== ZERO);
  const paid = Boolean(p && p.payer !== ZERO);
  // The invoice amount is set on-chain, and pay() always pulls exactly that amount — but
  // "paid" alone still proves nothing until the amounts are compared.
  const expected = inv?.amount ?? 0n;
  const fullyPaid = fullyPaidQuery.data === true && paid && p!.amount === expected;
  // Only show transaction details if that transaction really emitted Paid for this invoice.
  const paidLog =
    receipt.data && invoicePayAddress
      ? parseEventLogs({ abi: invoicePayAbi, logs: receipt.data.logs, eventName: "Paid" }).find(
          (l) => l.address.toLowerCase() === invoicePayAddress.toLowerCase() && l.args.invoiceId.toLowerCase() === invoiceId.toLowerCase(),
        )
      : undefined;
  const txMatches = Boolean(paidLog);
  const loading = invoice.isLoading || payment.isLoading || fullyPaidQuery.isLoading;

  return (
    <main className="shell" style={{ maxWidth: 760 }}>
      <div>
        <p className="eyebrow">Receipt · read from {appChain.name}</p>
        <h1>Invoice {shortInvoiceId(invoiceId as Hex)}</h1>
      </div>

      <section className="card stack">
        {!invoicePayAddress ? (
          <div className="stack">
            <span className="status-pill warn">Can&apos;t check</span>
            <p style={{ color: "var(--text-muted)" }}>No InvoicePay is configured for {appChain.name} in this app.</p>
          </div>
        ) : loading ? (
          <p className="empty">Reading InvoicePay.invoiceOf…</p>
        ) : invoice.isError || payment.isError || !exists ? (
          <div className="stack">
            <span className="status-pill warn">Invoice not found</span>
            <p style={{ color: "var(--text-muted)" }}>
              No invoice with this id exists on {appChain.name}. It may be on another network — use the network switcher in the header to
              check.
            </p>
          </div>
        ) : !paid ? (
          <div className="stack">
            <span className="status-pill warn">Not paid</span>
            <p style={{ color: "var(--text-muted)" }}>
              No payment is recorded for this invoice on {appChain.name}. If you just paid, wait a few seconds and refresh.
            </p>
            <dl className="kv">
              <dt>Invoice id</dt>
              <dd>{invoiceId}</dd>
              <dt>Merchant</dt>
              <dd>{inv!.merchant}</dd>
              <dt>Amount due</dt>
              <dd>
                {formatUnits(expected, token.decimals)} {token.symbol}
              </dd>
              <dt>Due</dt>
              <dd>{inv!.dueAt === 0n ? "No due date" : new Date(Number(inv!.dueAt) * 1000).toLocaleString()}</dd>
            </dl>
            <Link href={`/pay/${invoiceId}`} className="btn secondary">
              Pay this invoice
            </Link>
          </div>
        ) : (
          <>
            <div className="check-top" style={{ alignItems: "center" }}>
              <span className={`status-pill ${fullyPaid ? "good" : "warn"}`}>{fullyPaid ? "Paid ✓ amount verified" : "Wrong amount"}</span>
              <span className="fine">{new Date(Number(p!.paidAt) * 1000).toLocaleString()}</span>
            </div>
            <div className="receipt-amount">
              {formatUnits(p!.amount, token.decimals)} <small style={{ fontSize: "0.4em", color: "var(--text-muted)" }}>{token.symbol}</small>
            </div>
            {!fullyPaid && (
              <p className="fine">
                This invoice costs {formatUnits(expected, token.decimals)} {token.symbol}, but {formatUnits(p!.amount, token.decimals)} was
                paid. Don&apos;t treat it as settled.
              </p>
            )}
            <dl className="kv">
              <dt>Invoice id</dt>
              <dd>{invoiceId}</dd>
              <dt>Amount due</dt>
              <dd>
                {formatUnits(expected, token.decimals)} {token.symbol}
              </dd>
              <dt>Payer</dt>
              <dd>{hasExplorer ? <a href={addressUrl(p!.payer)} target="_blank" rel="noreferrer">{p!.payer}</a> : p!.payer}</dd>
              <dt>Merchant</dt>
              <dd>{hasExplorer ? <a href={addressUrl(inv!.merchant)} target="_blank" rel="noreferrer">{inv!.merchant}</a> : inv!.merchant}</dd>
              <dt>InvoicePay</dt>
              <dd>{invoicePayAddress}</dd>
              {txMatches && receipt.data && (
                <>
                  <dt>Block</dt>
                  <dd>{receipt.data.blockNumber.toString()}</dd>
                  <dt>Gas used</dt>
                  <dd>{receipt.data.gasUsed.toString()}</dd>
                  <dt>Submitted by</dt>
                  <dd>{receipt.data.from}</dd>
                  <dt>Transaction</dt>
                  <dd>{hasExplorer ? <a href={txUrl(tx!)} target="_blank" rel="noreferrer">{tx}</a> : tx}</dd>
                </>
              )}
            </dl>
            {tx && receipt.data && !txMatches && (
              <p className="fine">The transaction in this link isn&apos;t the payment for this invoice, so it isn&apos;t shown.</p>
            )}
            {txMatches && receipt.data && p && receipt.data.from.toLowerCase() !== p.payer.toLowerCase() && (
              <p className="fine">The payer didn&apos;t send this transaction: a relayer submitted the payer&apos;s signature (gasless mode).</p>
            )}
          </>
        )}
      </section>

      <p className="fine">
        This page trusts nothing but the chain: it calls <code>InvoicePay.invoiceOf(invoiceId)</code> and{" "}
        <code>InvoicePay.paymentOf(invoiceId)</code> and checks the amount — never <code>isPaid</code> alone. Your backend should do the
        same before it ships an order. <Link href="/invoices">Create an invoice</Link>
      </p>
    </main>
  );
}

export default function ReceiptPage() {
  return (
    <Suspense fallback={<main className="shell"><div className="card empty">Loading receipt…</div></main>}>
      <ReceiptPageInner />
    </Suspense>
  );
}
