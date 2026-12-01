import { formatUnits, keccak256, parseUnits, toHex, type Address, type Hex, type PublicClient } from "viem";
import { invoicePayAbi, TUSD8_DECIMALS } from "@aevum-kit/aevum";

/**
 * Invoices in AevumPay. The chain is authoritative: the amount, merchant, due date and
 * paid state all live in InvoicePay. Anything in a pay link or localStorage is display
 * only — the pages always re-read the invoice from the chain before showing it as paid.
 */

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;

/** Invoices created in this browser, for the dashboard on /invoices. */
export const INVOICES_STORAGE_KEY = "aevumpay:invoices";

export interface StoredInvoice {
  id: Hex;
  /** Decimal string, e.g. "12.50". */
  amount: string;
  description: string;
  /** Unix seconds, 0 = no due date. */
  dueAt: number;
  /** Unix seconds. */
  createdAt: number;
}

/** An unguessable invoice id: 32 random bytes, hashed. Nobody can guess another merchant's id. */
export function newInvoiceId(): Hex {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return keccak256(toHex(bytes));
}

/**
 * "12.50" -> 12500000n (tUSD8 has 6 decimals). Rejects zero/negative amounts, more than
 * 6 decimals, and anything that isn't a plain decimal number.
 */
export function parseAmountToUnits(value: string): bigint {
  const v = value.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(v)) {
    throw new Error("Enter an amount like 12.50 (up to 6 decimals).");
  }
  const units = parseUnits(v, TUSD8_DECIMALS);
  if (units <= 0n) throw new Error("The amount must be more than zero.");
  return units;
}

/** 12500000n -> "12.5". */
export function formatAmount(units: bigint, decimals: number = TUSD8_DECIMALS): string {
  return formatUnits(units, decimals);
}

/** Short, human-friendly label for a bytes32 invoice id. */
export function shortInvoiceId(invoiceId: Hex): string {
  return `#${invoiceId.slice(2, 6).toUpperCase()}-${invoiceId.slice(-4).toUpperCase()}`;
}

/** The descriptionHash stored on-chain for an invoice. The description itself never goes on-chain. */
export function descriptionHash(description: string): Hex {
  return keccak256(toHex(description));
}

export function isInvoiceId(value: string | null | undefined): value is Hex {
  return typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value);
}

export interface PayLinkParams {
  description?: string;
  /** Decimal string, e.g. "12.50". */
  amount?: string;
  /** Unix seconds, 0 = no due date. */
  dueAt?: number;
}

/**
 * The shareable pay link. DISPLAY ONLY: the description, amount and due date in the URL
 * are a convenience for the payer — /pay/[invoiceId] reads the real values from the
 * chain and never trusts these params.
 */
export function encodePayLink(invoiceId: Hex, params: PayLinkParams): string {
  const q = new URLSearchParams();
  if (params.description) q.set("desc", params.description);
  if (params.amount) q.set("amount", params.amount);
  if (params.dueAt) q.set("due", String(params.dueAt));
  const query = q.toString();
  return `/pay/${invoiceId}${query ? `?${query}` : ""}`;
}

export function decodePayLink(search: URLSearchParams): PayLinkParams {
  const description = search.get("desc") ?? undefined;
  const amount = search.get("amount") ?? undefined;
  const dueRaw = search.get("due");
  const dueAt = dueRaw && /^\d+$/.test(dueRaw) ? Number(dueRaw) : undefined;
  return { description, amount, dueAt };
}

export interface InvoiceStatus {
  exists: boolean;
  merchant: Address;
  amount: bigint;
  /** Unix seconds, 0 = no due date. */
  dueAt: bigint;
  /** Unix seconds. */
  createdAt: bigint;
  descriptionHash: Hex;
  /** A payment record exists (payer != zero address). */
  paid: boolean;
  paidAmount: bigint;
  /** Unix seconds, 0 = never paid. */
  paidAt: bigint;
  /**
   * The only "paid" that counts: a payment exists AND its amount equals the invoice
   * amount. Never show an invoice as paid from isPaid alone.
   */
  fullyPaid: boolean;
  expired: boolean;
}

/**
 * Read an invoice's full status from the chain: invoiceOf + paymentOf + isFullyPaid.
 * `exists` is false when no invoice was ever created with this id (merchant is the
 * zero address).
 */
export async function invoiceStatus(
  client: PublicClient,
  invoicePay: Address,
  invoiceId: Hex,
): Promise<InvoiceStatus> {
  const [invoice, payment, fullyPaid] = await Promise.all([
    client.readContract({ address: invoicePay, abi: invoicePayAbi, functionName: "invoiceOf", args: [invoiceId] }),
    client.readContract({ address: invoicePay, abi: invoicePayAbi, functionName: "paymentOf", args: [invoiceId] }),
    client.readContract({ address: invoicePay, abi: invoicePayAbi, functionName: "isFullyPaid", args: [invoiceId] }),
  ]);
  const exists = invoice.merchant !== ZERO_ADDRESS;
  const paid = payment.payer !== ZERO_ADDRESS;
  const now = BigInt(Math.floor(Date.now() / 1000));
  return {
    exists,
    merchant: invoice.merchant,
    amount: invoice.amount,
    dueAt: invoice.dueAt,
    createdAt: invoice.createdAt,
    descriptionHash: invoice.descriptionHash,
    paid,
    paidAmount: payment.amount,
    paidAt: payment.paidAt,
    fullyPaid,
    expired: invoice.dueAt !== 0n && now > invoice.dueAt,
  };
}
