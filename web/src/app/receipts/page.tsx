"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { isInvoiceId } from "@/lib/invoice";

export default function ReceiptsPage() {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  function onLookup(e: React.FormEvent) {
    e.preventDefault();
    const id = value.trim();
    if (!isInvoiceId(id)) {
      setError("That isn't a valid invoice id. Invoice ids are 32-byte hex values (0x + 64 characters).");
      return;
    }
    router.push(`/receipts/${id}`);
  }

  return (
    <main className="shell" style={{ maxWidth: 760 }}>
      <div className="page-head">
        <div>
          <p className="eyebrow">AevumPay · Receipts</p>
          <h1>Look up a receipt</h1>
          <p className="lede">
            Paste an invoice id to see the invoice and its payment, read from the chain. A receipt only counts as paid when the payment
            amount equals the invoice amount.
          </p>
        </div>
      </div>

      <section className="card stack">
        <form onSubmit={onLookup} className="stack">
          <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span style={{ fontWeight: 600 }}>Invoice id</span>
            <input
              className="field"
              placeholder="0x…"
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                setError(null);
              }}
            />
          </label>
          {error && (
            <div className="notice bad" role="alert">
              <span>{error}</span>
            </div>
          )}
          <button type="submit" className="btn big block">
            Look up receipt
          </button>
        </form>
        <p className="fine">
          The receipt trusts nothing but the chain: it calls <code>InvoicePay.invoiceOf</code> and <code>InvoicePay.paymentOf</code> and
          checks the amount. A merchant&apos;s backend should do the same before shipping anything.
        </p>
      </section>
    </main>
  );
}
