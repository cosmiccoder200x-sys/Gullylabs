import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  allowedCheckoutOrigin,
  assertEvidence,
  assertPaymentMode,
  evidence,
  paise,
  PaymentError,
  processWebhook,
  providerJson,
  verifyHmac,
} from "../supabase/functions/_shared/payment-core.ts";

const secret = "unit-test-only-not-a-real-secret";
const payment = {
  id: "pay_test123",
  order_id: "order_test123",
  amount: 149900,
  currency: "INR",
  status: "captured",
  captured: true,
};
const expected = {
  orderId: payment.order_id,
  paymentId: payment.id,
  amount: payment.amount,
  currency: "INR",
};
const signed = (payload: unknown) => {
  const raw = JSON.stringify(payload);
  return [raw, createHmac("sha256", secret).update(raw).digest("hex")] as const;
};
const capturedEvent = (p = payment) => ({
  event: "payment.captured",
  payload: { payment: { entity: p } },
});
const status = (n: number) => (error: unknown) =>
  error instanceof PaymentError && error.status === n;

test("captured payment must match all trusted order fields", () => {
  assert.doesNotThrow(() => assertEvidence(evidence(payment, "captured"), expected));
  assert.throws(
    () => assertEvidence(evidence({ ...payment, amount: 1 }, "captured"), expected),
    status(409),
  );
  assert.throws(() => evidence({ ...payment, currency: "USD" }, "captured"), status(409));
  assert.throws(
    () => assertEvidence(evidence({ ...payment, order_id: "order_other" }, "captured"), expected),
    status(409),
  );
  assert.throws(
    () => assertEvidence(evidence({ ...payment, id: "pay_other" }, "captured"), expected),
    status(409),
  );
});

test("authorized-only, missing amount, invalid capture and failed status cannot settle as paid", () => {
  for (const p of [
    { ...payment, status: "authorized", captured: false },
    { ...payment, captured: false },
    { ...payment, status: "failed" },
    { ...payment, amount: undefined },
    { ...payment, amount: "149900" },
  ])
    assert.throws(() => evidence(p, "captured"), status(409));
});

test("paise conversion rejects invalid amounts", () => {
  assert.equal(paise("1499.00"), 149900);
  for (const v of [0, -1, null, "invalid", 1.001]) assert.throws(() => paise(v), status(409));
});

test("HMAC is verified against the original body and secret", async () => {
  const [raw, signature] = signed(capturedEvent());
  assert.equal(await verifyHmac(raw, signature, secret), true);
  assert.equal(await verifyHmac(raw + " ", signature, secret), false);
  assert.equal(await verifyHmac(raw, signature, "wrong"), false);
});

test("provider fetch fails closed on HTTP failure, malformed JSON or transport failure", async () => {
  const mocks = [
    async () => new Response("error", { status: 500 }),
    async () => new Response("not-json"),
    async () => {
      throw new Error("network down");
    },
  ];
  for (const request of mocks) {
    await assert.rejects(
      providerJson("/payments/pay_test123", "test-key", secret, {}, request),
      status(503),
    );
  }
});

test("webhook invalid signature and authorized-only payment never reach settlement", async () => {
  let writes = 0;
  const settle = async () => {
    writes++;
  };
  const [raw] = signed(capturedEvent());
  await assert.rejects(processWebhook(raw, "00".repeat(32), secret, settle), status(400));
  const [authorized, sig] = signed(
    capturedEvent({ ...payment, status: "authorized", captured: false }),
  );
  await assert.rejects(processWebhook(authorized, sig, secret, settle), status(409));
  assert.equal(writes, 0);
});

test("webhook persistence errors are retryable; duplicates call the idempotent settlement boundary", async () => {
  const [raw, signature] = signed(capturedEvent());
  const settled = new Set<string>();
  let attempts = 0;
  const settle = async (p: ReturnType<typeof evidence>) => {
    attempts++;
    if (attempts === 1) throw new Error("database unavailable");
    settled.add(p.paymentId);
  };
  await assert.rejects(processWebhook(raw, signature, secret, settle), status(503));
  assert.equal(settled.size, 0);
  await processWebhook(raw, signature, secret, settle);
  await processWebhook(raw, signature, secret, settle);
  assert.equal(attempts, 3);
  assert.equal(settled.size, 1);
});

test("order.paid requires matching captured payment evidence", async () => {
  let writes = 0;
  const settle = async () => {
    writes++;
  };
  const order = { id: payment.order_id, status: "paid", amount: payment.amount, currency: "INR" };
  const [valid, goodSig] = signed({
    event: "order.paid",
    payload: { order: { entity: order }, payment: { entity: payment } },
  });
  await processWebhook(valid, goodSig, secret, settle);
  const [bad, badSig] = signed({
    event: "order.paid",
    payload: { order: { entity: { ...order, amount: 1 } }, payment: { entity: payment } },
  });
  await assert.rejects(processWebhook(bad, badSig, secret, settle), status(409));
  assert.equal(writes, 1);
});

test("checkout origins are exact, configured, and do not allow arbitrary subdomains", () => {
  const allowed = "https://gullylab.vercel.app,http://localhost:3000";
  assert.equal(allowedCheckoutOrigin("https://gullylab.vercel.app", allowed), true);
  assert.equal(allowedCheckoutOrigin("http://localhost:3000", allowed), true);
  assert.equal(allowedCheckoutOrigin("https://gullylab.vercel.app.evil.example", allowed), false);
  assert.equal(allowedCheckoutOrigin("https://other.vercel.app", allowed), false);
  assert.equal(allowedCheckoutOrigin("https://gullylab.vercel.app", undefined), false);
  assert.equal(allowedCheckoutOrigin("https://gullylab.vercel.app", "*"), false);
});

test("payment mode defaults to test and rejects accidental live keys", () => {
  assert.doesNotThrow(() => assertPaymentMode("rzp_test_example", undefined));
  assert.doesNotThrow(() => assertPaymentMode("rzp_live_example", "live"));
  assert.throws(() => assertPaymentMode("rzp_live_example", undefined), status(503));
  assert.throws(() => assertPaymentMode("rzp_test_example", "live"), status(503));
  assert.throws(() => assertPaymentMode("rzp_test_example", "invalid"), status(503));
});
