"use client";

import { getLogsChunked, invoicePayAbi, txUrl } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { formatUnits, getAbiItem, type Hex, type PublicClient } from "viem";
import { useAccount, useConfig, usePublicClient, useReadContracts } from "wagmi";
import { simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { CheckIcon } from "@/components/Icons";
import { useToken } from "@/components/useToken";
import { explain } from "@/lib/errors";
import {
  INVOICES_STORAGE_KEY,
  descriptionHash,
  encodePayLink,
  formatAmount,
  newInvoiceId,
  parseAmountToUnits,
  shortInvoiceId,
  type StoredInvoice,
} from "@/lib/invoice";
import { useNetwork } from "@/lib/network";

const ZERO = "0x0000000000000000000000000000000000000000";

function loadStored(): StoredInvoice[] {
  try {
    const raw = localStorage.getItem(INVOICES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as StoredInvoice[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Live on-chain status for one invoice from the dashboard list. */
function InvoiceStatus({ invoice }: { invoice: StoredInvoice }) {
  const { net } = useNetwork();
  const appChain = net.chain;
  const invoicePayAddress = net.invoicePay;
  const token = useToken();
  const status = useReadContracts({
    contracts: invoicePayAddress
      ? [
          { address: invoicePayAddress, abi: invoicePayAbi, functionName: "invoiceOf", args: [invoice.id], chainId: appChain.id },
          { address: invoicePayAddress, abi: invoicePayAbi, functionName: "paymentOf", args: [invoice.id], chainId: appChain.id },
          { address: invoicePayAddress, abi: invoicePayAbi, functionName: "isFullyPaid", args: [invoice.id], chainId: appChain.id },
        ]
      : [],
    query: { enabled: Boolean(invoicePayAddress) },
  });
  const inv = status.data?.[0]?.result as
    | { merchant: string; amount: bigint; dueAt: bigint; createdAt: bigint; descriptionHash: Hex }
    | undefined;
  const pay = status.data?.[1]?.result as { payer: string; paidAt: bigint; amount: bigint } | undefined;
  const fullyPaid = status.data?.[2]?.result as boolean | undefined;

  if (!invoicePayAddress) return <span className="status-pill warn">No contract</span>;
  if (status.isLoading) return <span className="fine">Checking…</span>;
  if (status.isError || !inv) return <span className="status-pill warn">Can&apos;t check</span>;
  if (inv.merchant === ZERO) return <span className="status-pill warn">Not on chain</span>;
  if (fullyPaid) {
    return (
      <span className="status-pill good">
        Paid ✓ {formatAmount(pay?.amount ?? 0n, token.decimals)} {token.symbol} verified
      </span>
    );
  }
  const expired = inv.dueAt !== 0n && BigInt(Math.floor(Date.now() / 1000)) > inv.dueAt;
  if (expired) return <span className="status-pill warn">Expired</span>;
  return <span className="status-pill warn">Unpaid</span>;
}

export default function InvoicesPage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const invoicePayAddress = net.invoicePay;
  const hasExplorer = net.hasExplorer;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();
  const client = usePublicClient({ chainId: appChain.id }) as PublicClient | undefined;

  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ id: Hex; link: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [stored, setStored] = useState<StoredInvoice[]>([]);
  const [progress, setProgress] = useState(0);

  useEffect(() => setStored(loadStored()), []);

  function saveStored(next: StoredInvoice[]) {
    setStored(next);
    try {
      localStorage.setItem(INVOICES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Storage can be blocked (private mode, previews). The invoice is still on-chain.
    }
  }

  const recent = useQuery({
    queryKey: ["invoice-paid-logs", appChain.id, invoicePayAddress],
    enabled: Boolean(client && invoicePayAddress),
    queryFn: async () => {
      const head = await client!.getBlockNumber();
      const windowSize = 5_000n;
      let from = head > windowSize ? head - windowSize + 1n : 0n;
      if (net.deployBlock !== undefined && net.deployBlock > from) from = net.deployBlock;
      setProgress(0);
      const result = await getLogsChunked(client!, {
        address: invoicePayAddress!,
        event: getAbiItem({ abi: invoicePayAbi, name: "Paid" }),
        fromBlock: from,
        toBlock: head,
        onProgress: (done, total) => setProgress(total ? Number((done * 100n) / total) : 100),
      });
      return { from, head, items: [...result].reverse() };
    },
  });

  async function onCreate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setCreated(null);
    if (!address || !invoicePayAddress) return;
    let units: bigint;
    try {
      units = parseAmountToUnits(amount);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid amount.");
      return;
    }
    if (!description.trim()) {
      setError("Add a short description so the payer knows what this is for.");
      return;
    }
    let dueAt = 0n;
    if (due) {
      const ts = Math.floor(new Date(due).getTime() / 1000);
      if (Number.isNaN(ts)) {
        setError("That due date isn't valid.");
        return;
      }
      if (ts <= Math.floor(Date.now() / 1000)) {
        setError("The due date must be in the future.");
        return;
      }
      dueAt = BigInt(ts);
    }
    setBusy(true);
    try {
      const id = newInvoiceId();
      const { request } = await simulateContract(config, {
        account: address,
        address: invoicePayAddress,
        abi: invoicePayAbi,
        functionName: "createInvoice",
        args: [id, units, dueAt, descriptionHash(description.trim())],
        chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain. No invoice was created.");
      const entry: StoredInvoice = {
        id,
        amount: amount.trim(),
        description: description.trim(),
        dueAt: Number(dueAt),
        createdAt: Math.floor(Date.now() / 1000),
      };
      saveStored([entry, ...stored]);
      setCreated({ id, link: encodePayLink(id, { description: entry.description, amount: entry.amount, dueAt: entry.dueAt || undefined }) });
      setAmount("");
      setDescription("");
      setDue("");
    } catch (err) {
      setError(explain(err));
    } finally {
      setBusy(false);
    }
  }

  async function copyLink(link: string) {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${link}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Couldn't copy automatically — select the link and copy it manually.");
    }
  }

  const cta = !isConnected
    ? "Connect a wallet to create invoices"
    : !onChain
      ? "Switch network to create invoices"
      : !invoicePayAddress
        ? "Deploy InvoicePay first"
        : busy
          ? "Check your wallet…"
          : "Create invoice";

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">AevumPay · Invoices</p>
          <h1>Create an invoice</h1>
          <p className="lede">
            Set an amount in {token.symbol} and a description. Your wallet writes the invoice to InvoicePay, and you get a pay link to share.
            The amount is fixed on-chain — the payer can&apos;t change it.
          </p>
        </div>
      </div>

      {!invoicePayAddress ? (
        <div className="card empty">
          No InvoicePay configured for {net.label}. Set <code>NEXT_PUBLIC_INVOICEPAY_{net.key.toUpperCase()}</code> in{" "}
          <code>web/.env.local</code>.
        </div>
      ) : (
        <div className="row">
          <section className="card stack" aria-label="Create invoice" style={{ flex: "1 1 340px" }}>
            <form onSubmit={onCreate} className="stack">
              <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span style={{ fontWeight: 600 }}>Amount ({token.symbol})</span>
                <input className="field" inputMode="decimal" placeholder="12.50" value={amount} onChange={(e) => setAmount(e.target.value)} disabled={busy} />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span style={{ fontWeight: 600 }}>Description</span>
                <input className="field" placeholder="e.g. Design work — March" value={description} onChange={(e) => setDescription(e.target.value)} disabled={busy} maxLength={200} />
                <span className="fine">Shown to the payer. Only its hash is stored on-chain.</span>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span style={{ fontWeight: 600 }}>Due date (optional)</span>
                <input className="field" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} disabled={busy} />
                <span className="fine">After this date the invoice can no longer be paid. Leave empty for no deadline.</span>
              </label>
              {error && (
                <div className="notice bad" role="alert">
                  <strong>Couldn&apos;t create the invoice</strong>
                  <span>{error}</span>
                </div>
              )}
              <button type="submit" className="btn big block" disabled={busy || !onChain || !invoicePayAddress}>
                {cta}
              </button>
            </form>

            {created && (
              <div className="notice good" role="status">
                <strong>Invoice created — share this link</strong>
                <span className="mono" style={{ overflowWrap: "anywhere" }}>
                  {created.link}
                </span>
                <span style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                  <button type="button" className="btn small" onClick={() => copyLink(created.link)}>
                    {copied ? "Copied ✓" : "Copy link"}
                  </button>
                  <Link href={created.link} className="btn small secondary">
                    Open pay page
                  </Link>
                </span>
              </div>
            )}
          </section>

          <section className="card stack" aria-label="Your invoices" style={{ flex: "1.3 1 420px" }}>
            <h2>Your invoices</h2>
            <p className="sub">Invoices created in this browser. Status is read live from the chain.</p>
            {stored.length === 0 ? (
              <p className="empty">No invoices yet. Create your first one on the left.</p>
            ) : (
              <div className="stack">
                {stored.map((inv) => (
                  <div key={inv.id} style={{ borderTop: "1px solid var(--line)", paddingTop: 16 }}>
                    <div className="check-top" style={{ alignItems: "center" }}>
                      <Link href={encodePayLink(inv.id, { description: inv.description, amount: inv.amount, dueAt: inv.dueAt || undefined })} className="mono">
                        {shortInvoiceId(inv.id)}
                      </Link>
                      <InvoiceStatus invoice={inv} />
                    </div>
                    <p style={{ marginTop: 6 }}>
                      {inv.description} · <span className="num">{inv.amount} {token.symbol}</span>
                    </p>
                    <p className="fine">
                      Created {new Date(inv.createdAt * 1000).toLocaleString()}
                      {inv.dueAt ? ` · due ${new Date(inv.dueAt * 1000).toLocaleString()}` : " · no due date"}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      <section className="card flush" aria-label="Recent payments">
        <div style={{ padding: "16px 20px", borderBottom: "1px solid var(--line)" }}>
          <h2>Recent payments</h2>
          <p className="sub" style={{ marginBottom: 0 }}>
            Every <code>Paid</code> event from InvoicePay, newest first.
          </p>
        </div>
        {!invoicePayAddress ? (
          <p className="empty">No InvoicePay configured for {net.label}.</p>
        ) : recent.isFetching && !recent.data ? (
          <div style={{ padding: "16px 20px" }} aria-live="polite">
            <div className="progress" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
              <span style={{ width: `${progress}%` }} />
            </div>
            <p className="fine" style={{ marginTop: 8 }}>
              Scanning blocks, 1,000 at a time… {progress}%
            </p>
          </div>
        ) : recent.error ? (
          <p className="empty">Couldn&apos;t read events: {(recent.error as Error).message}</p>
        ) : recent.data && recent.data.items.length === 0 ? (
          <p className="empty">
            No payments in blocks {recent.data.from.toString()}–{recent.data.head.toString()} yet.{" "}
            <Link href="/invoices">Create an invoice</Link> and pay it.
          </p>
        ) : recent.data ? (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Invoice</th>
                  <th>Payer</th>
                  <th className="right">Amount</th>
                  <th className="right">Block</th>
                  <th>Links</th>
                </tr>
              </thead>
              <tbody>
                {recent.data.items.map((l) => (
                  <tr key={`${l.transactionHash}-${l.logIndex}`}>
                    <td className="mono">{l.args.invoiceId ? shortInvoiceId(l.args.invoiceId) : "—"}</td>
                    <td className="mono">{l.args.payer ? `${l.args.payer.slice(0, 6)}…${l.args.payer.slice(-4)}` : "—"}</td>
                    <td className="right num">
                      {formatUnits(l.args.amount ?? 0n, token.decimals)} {token.symbol}
                    </td>
                    <td className="right num">{l.blockNumber?.toString()}</td>
                    <td style={{ display: "flex", gap: 14 }}>
                      {l.args.invoiceId && <Link href={`/receipts/${l.args.invoiceId}?tx=${l.transactionHash}&chain=${appChain.id}`}>Receipt</Link>}
                      {hasExplorer && l.transactionHash && (
                        <a href={txUrl(l.transactionHash)} target="_blank" rel="noreferrer">
                          Tx
                        </a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <p className="fine" style={{ padding: "12px 20px" }}>
          <CheckIcon /> Paid here means the event fired — a receipt still checks the amount against the invoice before calling it settled.
        </p>
      </section>
    </main>
  );
}
