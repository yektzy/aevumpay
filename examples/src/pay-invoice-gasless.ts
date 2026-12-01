/**
 * The AI-agent demo for AevumPay (Native AI Assistants track): an agent reads an
 * invoice from the chain and pays it gaslessly — no browser, no clicks.
 *
 *   1. Agent reads the invoice on-chain (amount, merchant, due date).
 *   2. Agent checks it is unpaid, unexpired, and that the amount is sane.
 *   3. BUYER signs an EIP-3009 ReceiveWithAuthorization (off-chain, free).
 *   4. The signature is submitted — either through the app's relayer
 *      (RELAY_URL, e.g. http://localhost:3000/api/relay) or directly with
 *      RELAYER_KEY — and InvoicePay pulls exactly the invoice amount.
 *   5. Agent verifies the settlement: isFullyPaid must be true AND the recorded
 *      payment amount must equal the invoice amount. It never trusts isPaid alone.
 *
 *   INVOICE_ID=0x… pnpm example pay-invoice-gasless
 *   AMOUNT=… is NOT accepted: the amount always comes from the chain.
 *
 *   RELAY_URL=http://localhost:3000/api/relay INVOICE_ID=0x… pnpm example pay-invoice-gasless
 */
import { createWalletClient, formatUnits, http, parseSignature } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  aevumTestnet,
  authorizationWindow,
  checkoutTypedData,
  erc20Abi,
  invoicePayAbi,
  txUrl,
} from "@aevum-kit/aevum";
import { connect, required, requiredAddress, requiredKey } from "./env";

const { client, chain, rpcUrl } = await connect();
const invoicePay = requiredAddress("INVOICEPAY_ADDRESS");
const invoiceId = required("INVOICE_ID") as `0x${string}`;
const buyer = privateKeyToAccount(requiredKey("BUYER_KEY"));
const relayUrl = process.env.RELAY_URL?.trim();

// 1–2. Read the invoice and sanity-check it. The amount always comes from here.
const invoice = await client.readContract({ address: invoicePay, abi: invoicePayAbi, functionName: "invoiceOf", args: [invoiceId] });
if (invoice.merchant === "0x0000000000000000000000000000000000000000") {
  console.error(`Invoice ${invoiceId} does not exist on ${chain.name}.`);
  process.exit(1);
}
const now = BigInt(Math.floor(Date.now() / 1000));
if (invoice.dueAt !== 0n && now > invoice.dueAt) {
  console.error(`Invoice ${invoiceId} expired at ${new Date(Number(invoice.dueAt) * 1000).toISOString()}.`);
  process.exit(1);
}
const already = await client.readContract({ address: invoicePay, abi: invoicePayAbi, functionName: "isFullyPaid", args: [invoiceId] });
if (already) {
  console.error(`Invoice ${invoiceId} is already fully paid.`);
  process.exit(1);
}
const token = await client.readContract({ address: invoicePay, abi: invoicePayAbi, functionName: "token" });
const decimals = await client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" });
const amount = invoice.amount;
console.log(`Invoice ${invoiceId}`);
console.log(`  merchant ${invoice.merchant}  amount ${formatUnits(amount, decimals)} tUSD8  due ${invoice.dueAt === 0n ? "none" : new Date(Number(invoice.dueAt) * 1000).toISOString()}`);

// 3. Buyer signs. The nonce ties the signature to this invoice id.
const nonce = await client.readContract({ address: invoicePay, abi: invoicePayAbi, functionName: "authorizationNonce", args: [invoiceId] });
const { validAfter, validBefore } = authorizationWindow(600);
const signature = await buyer.signTypedData(
  checkoutTypedData(chain.id, token, { from: buyer.address, to: invoicePay, value: amount, validAfter, validBefore, nonce }),
);
console.log(`Buyer ${buyer.address} signed ${formatUnits(amount, decimals)} tUSD8 for this invoice.`);

let hash: `0x${string}`;

// 4a. Through the app's relayer (it re-checks the invoice amount on-chain first).
if (relayUrl) {
  const res = await fetch(relayUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      orderId: invoiceId,
      from: buyer.address,
      amount: amount.toString(),
      validAfter: validAfter.toString(),
      validBefore: validBefore.toString(),
      signature,
      chainId: chain.id,
    }),
  });
  const body = (await res.json()) as { hash?: `0x${string}`; error?: string };
  if (!res.ok || !body.hash) {
    console.error(`Relayer refused: ${body.error ?? res.status}`);
    process.exit(1);
  }
  hash = body.hash;
  console.log(`Relayer submitted: ${hash}`);
} else {
  // 4b. Direct submit with the relayer key (local fork / own backend).
  const relayer = createWalletClient({
    account: privateKeyToAccount(requiredKey("RELAYER_KEY")),
    chain,
    transport: http(rpcUrl),
  });
  const { v, r, s, yParity } = parseSignature(signature);
  const call = {
    account: relayer.account,
    address: invoicePay,
    abi: invoicePayAbi,
    functionName: "payWithAuthorization",
    args: [invoiceId, buyer.address, validAfter, validBefore, v !== undefined ? Number(v) : 27 + (yParity ?? 0), r, s],
  } as const;
  await client.simulateContract(call);
  hash = await relayer.writeContract({ ...call, type: "legacy" });
  console.log(`Relayer ${relayer.account.address} submitted: ${hash}`);
}

const receipt = await client.waitForTransactionReceipt({ hash });
console.log(`Receipt: ${receipt.status} in block ${receipt.blockNumber}`);
console.log(chain.id === aevumTestnet.id ? txUrl(hash) : `tx ${hash}`);

// 5. Verify the settlement: fully paid AND the recorded amount equals the invoice amount.
const payment = await client.readContract({ address: invoicePay, abi: invoicePayAbi, functionName: "paymentOf", args: [invoiceId] });
const fullyPaid = await client.readContract({ address: invoicePay, abi: invoicePayAbi, functionName: "isFullyPaid", args: [invoiceId] });
console.log(`Payment recorded: payer ${payment.payer}, ${formatUnits(payment.amount, decimals)} tUSD8 at ${new Date(Number(payment.paidAt) * 1000).toISOString()}`);
if (!fullyPaid || payment.amount !== amount) {
  console.error("SETTLEMENT CHECK FAILED: recorded payment does not match the invoice amount.");
  process.exit(1);
}
console.log("Settlement verified: invoice fully paid for exactly the invoiced amount.");
