# Gullylabs — release acceptance record

Status on 2026-12-01: **NO-GO for real customer orders**. This checklist is not an assertion of launch readiness.

## Verified evidence

- PR #6 CI run 46703647282 passed application and database jobs; PR merged. Main CI must also pass for the final release commit.
- Hosted Supabase project has seven consolidated migrations; the two December forward migrations are not yet deployed. Fresh migration replay is not proof of compatibility with the hosted schema.
- Private Excel snapshot includes 20 public tables and 31 rows; not a restore-tested database backup. Never commit that workbook or customer information to this public repository.
- Vercel project retail-gem-quest has a READY production deployment and the assigned domain gullylab.vercel.app. Confirm final commit, commercial hosting entitlement and chosen public domain.
- Hosted catalog: 16 products, 12 active/in stock, all 12 active products lack recorded supplier_id, cost_price and image_url/images. Four inactive products must not be enabled without merchant approval.
- Site configuration contains editable placeholder business phone, address/company name and support email; legal pages are drafts. The current default CORS origin referenced an unrelated domain.

## Release gate 1 — owner-supplied business facts

- [ ] Confirm legal seller name, business address, working customer support email/phone, grievance contact and approved policies.
- [ ] Confirm lawful business/tax registrations, product labeling and applicable consumer-law obligations with an appropriate professional; do not invent registration or tax details.
- [ ] Verify real supplier availability, landed cost, product photos licensed for use, descriptions, delivery coverage, return eligibility and inventory for each active SKU. Remove unverified reviews, claims or discounts.
- [ ] Review final price including fees, shipping, returns, taxes where applicable, and margin. Confirm actual courier and COD availability.
- [ ] Approve privacy, terms, refund and shipping pages; remove developer-only template wording only after approval.
- [ ] Verify merchant account activation, settlement bank account, KYC and test/live separation directly in Razorpay dashboard. Verify hosting permits commercial use.

## Release gate 2 — database and functions

- [ ] Take and restore-test an actual SQL backup (and separately preserve required Storage objects). Excel is supplementary only.
- [ ] Rehearse ONLY the two forward migrations on an isolated copy of the actual hosted schema. Do not replay historical migrations against production.
- [ ] Obtain approval for a maintenance window and coordinated cutover; prevent checkout during migration.
- [ ] Apply verified forward migrations separately in order. Verify counts, grants, RLS, catalog, auth and payment RPCs. Re-run security advisors. Preserve existing records and migration history.
- [ ] Set Edge Function secret ALLOWED_ORIGIN=https://gullylab.vercel.app (or the confirmed exact storefront origin). Comma-separate approved origins only; no wildcard. Set RAZORPAY_MODE=test and use test key ID/secret and matching test webhook secret. Never commit secret values.
- [ ] Deploy all three updated payment functions with their shared modules as one coordinated rollout. Do not deploy them against the legacy schema.
- [ ] Verify webhook signature, mode, amount/currency, binding and captured-only settlement. Keep real payments off until all gates pass.

## Release gate 3 — acceptance testing

Record evidence and timestamps, not secrets. Use isolated test data; never replay production customer records for test orders.

| Scenario | Required outcome |
| --- | --- |
| Successful test payment | Exactly one captured payment and paid order; correct amount, order items and stock |
| Failed payment and retry | No paid order on failure; retry uses canonical provider order |
| Duplicate and late webhook | No duplicate payment or notification; cannot revert paid state |
| Tampered amount/currency/identity | Reject without unauthorized mutation |
| Network/database failure | No false success; retry can recover |
| COD and invalid shipping address | Correct totals, availability, and order state |
| Concurrent checkout | No oversell or double reservation |
| Abandoned checkout | Reconcile provider state before any stock release; never release captured order |
| Return/cancellation/refund | Owner-authorized process, provider refund confirmation and correct stock adjustment |
| Mobile/admin/anonymous access | Core journeys usable; no cross-account exposure |
| Delivery and support | Real tracking, confirmed delivery and working contact channel |

## Release gate 4 — operations

- [ ] Document and rehearse manual refund/cancellation/stock reconciliation until automation is implemented; designate owner and escalation process.
- [ ] Verify live notification delivery, monitor errors and webhook retries, and define incident/rollback procedure.
- [ ] Run realistic load checks against a test environment and review Free plan limits.
- [ ] Verify test records are isolated from real sales and test payment mappings cannot be reused with live credentials.
- [ ] Only after sign-off switch to live Razorpay keys, live webhook secret and explicit RAZORPAY_MODE=live; verify merchant configuration and record the first controlled real purchase with the owner's authorization.

No automated test alone establishes business readiness. Do not mark launch ready with unchecked gates.
