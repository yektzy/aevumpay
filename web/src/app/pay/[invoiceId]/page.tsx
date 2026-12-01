"use client";

import { authorizationWindow, checkoutTypedData, erc20Abi, invoicePayAbi, txUrl } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { formatUnits, type Hash, type Hex } from "viem";
import { useAccount, useConfig, useReadContract } from "wagmi";
import { readContract, signTypedData, simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { CheckIcon } from "@/components/Icons";
import { useToken } from "@/components/useToken";
import { explain } from "@/lib/errors";
import { decodePayLink, formatAmount, isInvoiceId, shortInvoiceId } from "@/lib/invoice";
import { useNetwork } from "@/lib/network";

type Mode = "gasless" | "standard";
type Phase = "idle" | "working" | "done" | "error";

const ZERO = "0x0000000000000000000000000000000000000000";

const STEPS: Record<Mode, { title: string; who: string }[]> = {
  gasless: [
    { title: "Sign payment authorization", who: "EIP-3009 · your wallet signs, no gas" },
    { title: "Relayer submits transaction", who: "payWithAuthorization · the relayer pays gas" },
    { title: "Confirmed on Aevum", who: "The Paid event is your receipt" },
  ],
  standard: [
    { title: "Approve tUSD8", who: "approve(InvoicePay, exact invoice amount) · you pay gas" },
    { title: "Pay invoice", who: "InvoicePay.pay(invoiceId) · you pay gas" },
    { title: "Confirmed on Aevum", who: "The Paid event is your receipt" },
  ],
};

function PayPageInner() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const invoicePayAddress = net.invoicePay;
  const hasExplorer = net.hasExplorer;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();

  const params = useParams<{ invoiceId: string }>();
  const search = useSearchParams();
  const invoiceId = params.invoiceId;
  const validId = isInvoiceId(invoiceId);
  // Display only: the description/amount/due in the link are a convenience. Everything
  // that matters — amount, merchant, due date, paid state — is read from the chain below.
  const linkParams = decodePayLink(search);

  const [mode, setMode] = useState<Mode>("gasless");
  const [step, setStep] = useState(0);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<Hash | null>(null);
  const [block, setBlock] = useState<bigint | null>(null);

  const relay = useQuery({
    queryKey: ["relay-status", appChain.id],
    queryFn: async () => (await fetch(`/api/relay?chainId=${appChain.id}`)).json() as Promise<{ enabled: boolean; relayer: string | null }>,
  });
  const gaslessAvailable = relay.data?.enabled ?? false;
  useEffect(() => {
    if (relay.data) setMode(relay.data.enabled ? "gasless" : "standard");
  }, [relay.data]);

  const invoice = useReadContract({
    address: invoicePayAddress,
    abi: invoicePayAbi,
    functionName: "invoiceOf",
    args: validId ? [invoiceId as Hex] : undefined,
    chainId: appChain.id,
    query: { enabled: validId && Boolean(invoicePayAddress) },
  });
  const payment = useReadContract({
    address: invoicePayAddress,
    abi: invoicePayAbi,
    functionName: "paymentOf",
    args: validId ? [invoiceId as Hex] : undefined,
    chainId: appChain.id,
    query: { enabled: validId && Boolean(invoicePayAddress) },
  });
  const fullyPaidQuery = useReadContract({
    address: invoicePayAddress,
    abi: invoicePayAbi,
    functionName: "isFullyPaid",
    args: validId ? [invoiceId as Hex] : undefined,
    chainId: appChain.id,
    query: { enabled: validId && Boolean(invoicePayAddress) },
  });

  const balance = useReadContract({
    address: token.address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: appChain.id,
    query: { enabled: onChain && Boolean(token.address) },
  });

  const inv = invoice.data;
  const pay = payment.data;
  const exists = Boolean(inv && inv.merchant !== ZERO);
  const amount = inv?.amount ?? 0n;
  const dueAt = inv?.dueAt ?? 0n;
  const expired = dueAt !== 0n && BigInt(Math.floor(Date.now() / 1000)) > dueAt;
  const fullyPaid = fullyPaidQuery.data === true || phase === "done";
  const paidByRecord = Boolean(pay && pay.payer !== ZERO);
  const enoughBalance = balance.data === undefined || balance.data >= amount;
  const busy = phase === "working";
  const isDone = phase === "done";
  const loading = invoice.isLoading || payment.isLoading || fullyPaidQuery.isLoading;

  function reset(nextMode = mode) {
    setMode(nextMode);
    setStep(0);
    setPhase("idle");
    setError(null);
    setTxHash(null);
    setBlock(null);
  }

  /** Stop before any signature or gas is spent if this invoice was already fully paid. */
  async function assertUnpaid(id: Hex) {
    if (!invoicePayAddress) return;
    const paid = await readContract(config, { address: invoicePayAddress, abi: invoicePayAbi, functionName: "isFullyPaid", args: [id], chainId: appChain.id });
    if (paid) throw new Error("This invoice is already paid.");
  }

  async function payGasless() {
    if (!address || !invoicePayAddress || !token.address || !validId) return;
    await assertUnpaid(invoiceId as Hex);
    // 1. Sign. The nonce comes from the contract and ties this signature to this invoice.
    const nonce = await readContract(config, { address: invoicePayAddress, abi: invoicePayAbi, functionName: "authorizationNonce", args: [invoiceId as Hex], chainId: appChain.id });
    const { validAfter, validBefore } = authorizationWindow(600);
    const signature = await signTypedData(config, {
      account: address,
      ...checkoutTypedData(appChain.id, token.address, { from: address, to: invoicePayAddress, value: amount, validAfter, validBefore, nonce }),
    });
    setStep(1);
    // 2. Hand it to the relayer (web/src/app/api/relay/route.ts).
    const res = await fetch("/api/relay", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chainId: appChain.id,
        orderId: invoiceId,
        from: address,
        amount: amount.toString(),
        validAfter: validAfter.toString(),
        validBefore: validBefore.toString(),
        signature,
      }),
    });
    const data = (await res.json()) as { hash?: Hash; error?: string };
    if (!res.ok || !data.hash) throw new Error(data.error ?? "The relayer didn't accept the payment.");
    setTxHash(data.hash);
    setStep(2);
    return data.hash;
  }

  async function payStandard() {
    if (!address || !invoicePayAddress || !token.address || !validId) return;
    await assertUnpaid(invoiceId as Hex);
    // 1. Approve exactly the invoice amount, never an unlimited amount.
    const allowance = await readContract(config, { address: token.address, abi: erc20Abi, functionName: "allowance", args: [address, invoicePayAddress], chainId: appChain.id });
    if (allowance < amount) {
      const approveHash = await writeContract(config, { address: token.address, abi: erc20Abi, functionName: "approve", args: [invoicePayAddress, amount], chainId: appChain.id });
      await waitForTransactionReceipt(config, { hash: approveHash, chainId: appChain.id });
    }
    setStep(1);
    // 2. Pay. The amount comes from the invoice on-chain — pay takes no amount argument.
    // Simulate first: a revert shows up here with its reason, before the wallet asks for gas.
    const { request } = await simulateContract(config, { account: address, address: invoicePayAddress, abi: invoicePayAbi, functionName: "pay", args: [invoiceId as Hex], chainId: appChain.id });
    const hash = await writeContract(config, request);
    setTxHash(hash);
    setStep(2);
    return hash;
  }

  async function onPay() {
    setError(null);
    setPhase("working");
    setStep(0);
    try {
      const hash = mode === "gasless" ? await payGasless() : await payStandard();
      if (!hash) throw new Error("Connect your wallet first.");
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain. Nothing was charged.");
      setBlock(receipt.blockNumber);
      setStep(3);
      setPhase("done");
      balance.refetch();
      payment.refetch();
      fullyPaidQuery.refetch();
    } catch (e) {
      setError(explain(e));
      setPhase("error");
    }
  }

  if (!validId) {
    return (
      <main className="shell">
        <h1>Invoice not found</h1>
        <p className="lede">That invoice id isn&apos;t valid. Invoice ids are 32-byte hex values (0x + 64 characters).</p>
        <Link href="/invoices" className="btn secondary">Create an invoice</Link>
      </main>
    );
  }

  const cta = (() => {
    if (!isConnected) return "Connect a wallet to pay";
    if (!onChain) return "Switch network to pay";
    if (!invoicePayAddress) return "InvoicePay isn't deployed on this network";
    if (phase === "done") return "Paid ✓";
    if (phase === "error") return mode === "gasless" ? "Sign again" : "Try again";
    if (busy) return ["Check your wallet…", mode === "gasless" ? "Waiting for relayer…" : "Check your wallet…", "Confirming…"][step] ?? "Working…";
    return mode === "gasless" ? `Sign & pay ${formatAmount(amount, token.decimals)} ${token.symbol}` : `Approve & pay ${formatAmount(amount, token.decimals)} ${token.symbol}`;
  })();
  const ctaDisabled = !onChain || !invoicePayAddress || busy || !exists || expired || fullyPaid || (!enoughBalance && !isDone);

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">AevumPay · Pay invoice</p>
          <h1>{linkParams.description ? linkParams.description : `Invoice ${shortInvoiceId(invoiceId as Hex)}`}</h1>
          <p className="lede">
            {linkParams.description
              ? "The description above comes from the pay link — the amount, merchant and due date below are read from the chain."
              : "Amount, merchant and due date are read from the chain."}
          </p>
        </div>
      </div>

      {!invoicePayAddress ? (
        <div className="card empty">
          No InvoicePay configured for {net.label}. Set <code>NEXT_PUBLIC_INVOICEPAY_{net.key.toUpperCase()}</code> in{" "}
          <code>web/.env.local</code>.
        </div>
      ) : loading ? (
        <div className="card empty">Reading the invoice from {appChain.name}…</div>
      ) : invoice.isError || !exists ? (
        <div className="card stack">
          <span className="status-pill warn">Invoice not found</span>
          <p style={{ color: "var(--text-muted)" }}>
            No invoice with this id exists on {appChain.name}. Check the link — or the invoice may be on another network. Use the network
            switcher in the header to check.
          </p>
          <Link href="/invoices" className="btn secondary">Create an invoice</Link>
        </div>
      ) : fullyPaid && pay ? (
        <section className="card stack" style={{ maxWidth: 760 }}>
          <div className="check-top" style={{ alignItems: "center" }}>
            <span className="status-pill good">Paid ✓ amount verified</span>
            <span className="fine">{pay.paidAt !== 0n ? new Date(Number(pay.paidAt) * 1000).toLocaleString() : ""}</span>
          </div>
          <div className="receipt-amount">
            {formatUnits(pay.amount, token.decimals)} <small style={{ fontSize: "0.4em", color: "var(--text-muted)" }}>{token.symbol}</small>
          </div>
          <p className="fine">
            The payment of {formatUnits(pay.amount, token.decimals)} {token.symbol} matches the invoice amount of{" "}
            {formatUnits(amount, token.decimals)} {token.symbol} exactly. That — not a flag alone — is what makes this invoice paid.
          </p>
          <dl className="kv">
            <dt>Invoice id</dt>
            <dd>{invoiceId}</dd>
            <dt>Payer</dt>
            <dd>{pay.payer}</dd>
            <dt>Merchant</dt>
            <dd>{inv?.merchant}</dd>
            <dt>Paid at</dt>
            <dd>{pay.paidAt !== 0n ? new Date(Number(pay.paidAt) * 1000).toLocaleString() : "—"}</dd>
            {txHash && (
              <>
                <dt>Transaction</dt>
                <dd>{hasExplorer ? <a href={txUrl(txHash)} target="_blank" rel="noreferrer">{txHash}</a> : txHash}</dd>
              </>
            )}
          </dl>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            {txHash && hasExplorer && (
              <a className="btn secondary" href={txUrl(txHash)} target="_blank" rel="noreferrer">View on explorer</a>
            )}
            <Link href={`/receipts/${invoiceId}${txHash ? `?tx=${txHash}&chain=${appChain.id}` : ""}`} className="btn secondary">View receipt</Link>
          </div>
        </section>
      ) : (
        <div className="row">
          <section className="card stack" aria-label="Invoice" style={{ flex: "1 1 340px" }}>
            <div className="check-top" style={{ alignItems: "baseline" }}>
              <h2>Invoice</h2>
              <span className="mono" style={{ color: "var(--text-muted)" }}>{shortInvoiceId(invoiceId as Hex)}</span>
            </div>
            <div className="receipt-amount" style={{ fontSize: 40 }}>
              {formatAmount(amount, token.decimals)} <small style={{ fontSize: "0.4em", color: "var(--text-muted)" }}>{token.symbol}</small>
            </div>
            <dl className="kv" style={{ fontSize: 13 }}>
              <dt>Merchant</dt>
              <dd>{inv?.merchant}</dd>
              <dt>Due</dt>
              <dd>{dueAt === 0n ? "No due date" : new Date(Number(dueAt) * 1000).toLocaleString()}</dd>
              <dt>Status</dt>
              <dd>{expired ? "Expired" : paidByRecord ? "Partial payment recorded — not fully paid" : "Unpaid"}</dd>
              <dt>Your balance</dt>
              <dd>{balance.data !== undefined ? `${formatUnits(balance.data, token.decimals)} ${token.symbol}` : "—"}</dd>
            </dl>
            {expired && (
              <div className="notice warn" role="status">
                <strong>This invoice has expired</strong>
                <span>It can no longer be paid. Ask the merchant for a new invoice.</span>
              </div>
            )}
            {paidByRecord && !fullyPaid && (
              <div className="notice warn" role="status">
                <strong>Payment recorded, but the amount doesn&apos;t match</strong>
                <span>
                  {formatUnits(pay!.amount, token.decimals)} {token.symbol} was paid against an invoice of{" "}
                  {formatUnits(amount, token.decimals)} {token.symbol}. This invoice is not settled.
                </span>
              </div>
            )}
          </section>

          <section className="card stack" aria-label="Payment" style={{ flex: "1.3 1 420px" }}>
            <div className="modes" role="radiogroup" aria-label="Payment mode">
              {(
                [
                  { id: "gasless", title: "Gasless", tag: "EIP-3009", desc: gaslessAvailable ? "Sign once. A relayer submits it. You need no tQDAY." : "Off: set RELAYER_PRIVATE_KEY in web/.env.local to enable." },
                  { id: "standard", title: "Standard", tag: "approve + pay", desc: "Two wallet transactions. You pay gas in tQDAY." },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  role="radio"
                  className="mode"
                  aria-checked={mode === m.id}
                  disabled={busy || (m.id === "gasless" && !gaslessAvailable)}
                  onClick={() => reset(m.id)}
                >
                  <span className="mode-top">
                    {m.title}
                    <span className="tag">{m.tag}</span>
                  </span>
                  <span className="mode-desc">{m.desc}</span>
                </button>
              ))}
            </div>

            <ol className="steps">
              {STEPS[mode].map((s, i) => {
                const done = step > i;
                const active = busy && step === i;
                return (
                  <li key={s.title} className={`step ${done ? "done" : active ? "active" : ""}`}>
                    <div className="step-dot">{done ? <CheckIcon /> : i + 1}</div>
                    <div className="step-body">
                      <div className="step-top">
                        <span className="step-title">{s.title}</span>
                        <span className="step-state">{done ? "Done" : active ? "In progress…" : "Waiting"}</span>
                      </div>
                      <p className="step-who">{s.who}</p>
                    </div>
                  </li>
                );
              })}
            </ol>

            {!enoughBalance && !isDone && (
              <div className="notice warn" role="status">
                <strong>Not enough {token.symbol}</strong>
                <span>
                  This invoice needs {formatAmount(amount, token.decimals)} {token.symbol}. See the{" "}
                  <Link href="/docs#tokens">Docs</Link> page for how to get test tokens.
                </span>
              </div>
            )}

            {error && (
              <div className="notice bad" role="alert">
                <strong>Payment didn&apos;t go through</strong>
                <span>{error}</span>
              </div>
            )}

            {phase === "done" && txHash && (
              <div className="notice good" role="status">
                <div className="row-between">
                  <strong>
                    Paid {formatAmount(amount, token.decimals)} {token.symbol}
                    {block !== null ? ` · confirmed in block ${block.toLocaleString("en-US")}` : ""}
                  </strong>
                  <span style={{ display: "flex", gap: 16 }}>
                    {hasExplorer && (
                      <a href={txUrl(txHash)} target="_blank" rel="noreferrer">
                        Explorer
                      </a>
                    )}
                    <Link href={`/receipts/${invoiceId}?tx=${txHash}&chain=${appChain.id}`}>View receipt</Link>
                  </span>
                </div>
              </div>
            )}

            <button type="button" className="btn big block" disabled={ctaDisabled} onClick={onPay}>
              {cta}
            </button>
            <p className="fine">
              {mode === "gasless"
                ? "The signature is valid for 10 minutes, for this exact invoice amount, and only for this invoice."
                : "The approval is for the exact invoice amount, never unlimited. The contract pulls exactly the invoice amount."}
            </p>
          </section>
        </div>
      )}
    </main>
  );
}

export default function PayPage() {
  return (
    <Suspense fallback={<main className="shell"><div className="card empty">Loading invoice…</div></main>}>
      <PayPageInner />
    </Suspense>
  );
}
