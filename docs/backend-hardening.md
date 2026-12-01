# Backend hardening: review and rollout checklist

This branch is a proposed backend repair, not a production deployment. It was prepared against repository migrations, not a live schema dump. Do not apply it to a hosted project until local and staging verification passes.

## Invariants

- Checkout derives identity from auth.uid(), rejects mismatched user IDs and stale or forged item lists, locks stored cart/catalog rows, and calculates prices, stock, shipping and discounts in PostgreSQL. The legacy RPC signatures remain compatible with existing checkout callers.
- Only authenticated callers can execute cart/order/coupon RPCs. Only the service role can bind a Razorpay order or settle captured/failed payments.
- Callback signatures use the stored Razorpay order ID; the backend also fetches the provider payment, rejects failed/non-JSON API responses, and requires captured status, matching provider IDs, integer paise and INR. Webhooks authenticate the raw body and require matching payment evidence; database errors produce retryable HTTP 503. Settlement locks the order and payment and commits both together.
- The same captured payment can be replayed without duplicate updates; a late failure cannot downgrade a paid order. A captured payment on a cancelled order is recorded without reviving fulfillment and must be reconciled/refunded by operations.
- Refund ownership is derived through orders. Return/chat inserts require ownership of linked orders and cannot spoof approval/agent state. Referrals are read-only for customers; attribution/rewards need a trusted backend/admin flow (not implemented here).

## Local-only verification

Use a clean disposable Supabase instance, never a linked production database. Install Node 22.16+ (or the Node version required by the locked Vite dependencies), Docker and a compatible Supabase CLI. Inspect CLI help because flags differ between versions.

1. Run `npm ci`.
2. Run `node --experimental-transform-types --test tests/payment-core.test.ts`.
3. Start the local Supabase stack with `supabase start`, then run `supabase db reset --local` on the disposable instance. If the installed CLI uses local by default, confirm via help. Never run a linked reset.
4. Execute `psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 -f supabase/tests/backend_hardening.sql` (use the local DB password from your CLI, not any hosted credential).
5. Generate types from the successfully replayed local schema with `supabase gen types typescript --local --schema public > src/integrations/supabase/types.ts`. Review the diff, especially payment-status types, and commit only verified generation.
6. Run `npx tsc --noEmit`, `npm run lint`, `npm run build`. Also check the three Edge Functions with Deno in a network-enabled isolated environment.
7. Replay an upgrade on a disposable snapshot of the actual prior schema and migration history. Fresh-install fixes to historical migration files are NOT applied retroactively to recorded migration versions; the two new migrations provide the forward security changes. Confirm the existing schema has all prerequisite tables/columns and status types before applying.

## Preflight and staged rollout

- Do not repair migration history or rewrite production rows without separate approval. Inspect the actual project migration list and schema in read-only mode; determine whether the September 19 migration was recorded, fully applied, or partially applied. If prerequisites are missing, author and verify a dedicated forward repair before proceeding.
- Check for multiple Razorpay payment records per internal order and duplicate non-null provider payment IDs; the new unique indexes deliberately reject conflicting legacy data. Reconcile with Razorpay evidence manually; never delete or mark legacy records paid from guesses. Investigate split order/payment states and historical rows marked paid without confirmed capture.
- The new payment status enum value is introduced in the first forward migration; the settlement migration follows after it is committed.
- In staging, suspend checkout during migration/function cutover, back up schema and data, apply approved forward migrations, deploy all three updated Edge Functions together and test COD, captured online payment, declined payment, authorized-only payment, and duplicate/out-of-order webhooks using Razorpay TEST credentials. Review the SQL test assertions and the generated types.
- Configure Supabase auth and service-role credentials only in server/Edge secrets. Configure `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` and exact comma-separated `ALLOWED_ORIGIN` values in the Edge environment. Webhook JWT verification is disabled only for the HMAC-authenticated webhook endpoint. Check the provider dashboard capture settings, subscribe to payment.captured, payment.failed, order.paid and verify retry delivery. The order-creation and verification functions still authenticate the user.
- If an external order is created but binding cannot persist, no provider order ID is returned to the browser. Concurrent creates can leave an unused external order; the database returns only the canonical bound order. Reconcile orphan provider orders by the deterministic receipt/internal order ID. No external API idempotency guarantee is assumed.
- Keep pending online orders recoverable through Account → Orders. Stock and coupon use are reserved at order creation as before. Expired unpaid order cancellation/stock and coupon release, automated refunds, and referral reward processing need separate tested business workflows before public launch. Do not silently release a reservation that might have been paid.
- No production migrations, secrets, webhook settings, or deployments were performed as part of these repository changes.
