
-- Atomic and service-only Razorpay binding and settlement.
-- Do not deduplicate legacy records automatically: index creation must fail on conflicting data.
CREATE UNIQUE INDEX IF NOT EXISTS uq_razorpay_internal_order ON public.payments(order_id)
  WHERE provider = 'razorpay';
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_unique_razorpay_order
  ON public.payments(provider_order_id) WHERE provider_order_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_razorpay_payment_id ON public.payments(provider_payment_id)
  WHERE provider = 'razorpay' AND provider_payment_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.bind_razorpay_order(
  p_order_id uuid, p_user_id uuid, p_provider_order_id text, p_amount_paise bigint, p_currency text
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE o public.orders%ROWTYPE; p public.payments%ROWTYPE;
BEGIN
  SELECT * INTO o FROM public.orders WHERE id=p_order_id AND user_id=p_user_id FOR UPDATE;
  IF NOT FOUND OR o.payment_method <> 'online' OR o.status='cancelled'
    OR o.fulfillment_status IN ('cancelled','returned','delivered')
    OR o.payment_status::text NOT IN ('pending','failed','authorized','processing') THEN
    RAISE EXCEPTION 'Order cannot accept payment';
  END IF;
  IF p_provider_order_id IS NULL OR p_provider_order_id !~ '^order_[A-Za-z0-9]+$'
    OR p_amount_paise IS NULL OR p_amount_paise <= 0
    OR p_amount_paise <> o.total*100 OR p_currency IS DISTINCT FROM o.currency OR o.currency <> 'INR' THEN
    RAISE EXCEPTION 'Invalid provider order';
  END IF;
  SELECT * INTO p FROM public.payments WHERE order_id=o.id AND provider='razorpay' FOR UPDATE;
  IF FOUND THEN
    IF p.provider_order_id IS NULL OR p.amount IS DISTINCT FROM o.total
      OR p.currency IS DISTINCT FROM o.currency
      OR p.status::text NOT IN ('pending','failed','authorized','processing') THEN
      RAISE EXCEPTION 'Payment mapping inconsistent; reconcile before retry';
    END IF;
    RETURN p.provider_order_id;
  END IF;
  INSERT INTO public.payments(order_id,provider,provider_order_id,amount,currency,status,method)
    VALUES(o.id,'razorpay',p_provider_order_id,o.total,o.currency,'pending','online');
  RETURN p_provider_order_id;
END $$;

CREATE OR REPLACE FUNCTION public.settle_razorpay_payment(
  p_provider_order_id text, p_provider_payment_id text, p_amount_paise bigint, p_currency text,
  p_payment_state text, p_order_id uuid DEFAULT NULL, p_user_id uuid DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_order_id uuid;
  o public.orders%ROWTYPE;
  p public.payments%ROWTYPE;
BEGIN
  IF p_provider_order_id IS NULL OR p_provider_order_id !~ '^order_[A-Za-z0-9]+$'
    OR p_provider_payment_id IS NULL OR p_provider_payment_id !~ '^pay_[A-Za-z0-9]+$'
    OR p_payment_state IS NULL OR p_payment_state NOT IN ('captured','failed')
    OR p_amount_paise IS NULL OR p_amount_paise <= 0 OR p_currency IS NULL
    OR (p_order_id IS NULL) <> (p_user_id IS NULL) THEN
    RAISE EXCEPTION 'Invalid payment evidence';
  END IF;
  SELECT order_id INTO v_order_id FROM public.payments
    WHERE provider='razorpay' AND provider_order_id=p_provider_order_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown provider order; retry after mapping is persisted'; END IF;
  -- Same lock ordering as bind_razorpay_order; one atomic transaction per transition.
  SELECT * INTO o FROM public.orders WHERE id=v_order_id FOR UPDATE;
  IF NOT FOUND OR (p_order_id IS NOT NULL AND (o.id <> p_order_id OR o.user_id <> p_user_id))
    OR o.payment_method <> 'online' THEN
    RAISE EXCEPTION 'Payment ownership or method mismatch';
  END IF;
  SELECT * INTO p FROM public.payments WHERE order_id=o.id AND provider='razorpay'
    AND provider_order_id=p_provider_order_id FOR UPDATE;
  IF NOT FOUND OR p.amount IS DISTINCT FROM o.total OR p.currency IS DISTINCT FROM o.currency
    OR p_amount_paise <> o.total*100 OR p_currency IS DISTINCT FROM o.currency OR o.currency <> 'INR' THEN
    RAISE EXCEPTION 'Payment amount, currency or mapping mismatch';
  END IF;

  IF p_payment_state='failed' THEN
    -- Late failures must not overwrite captured funds or terminal refunds.
    IF p.status::text IN ('paid','captured','refunded','cancelled') OR
       o.payment_status::text IN ('paid','captured','refunded','cancelled') THEN RETURN o.id; END IF;
    IF p.status::text <> 'failed' THEN
      UPDATE public.payments SET status='failed' WHERE id=p.id;
    END IF;
    IF o.payment_status::text <> 'failed' THEN
      UPDATE public.orders SET payment_status='failed' WHERE id=o.id;
    END IF;
    RETURN o.id;
  END IF;

  IF p.provider_payment_id IS NOT NULL AND p.provider_payment_id <> p_provider_payment_id THEN
    RAISE EXCEPTION 'Conflicting captured payment; reconcile manually';
  END IF;
  IF p.status::text IN ('refunded','cancelled') OR o.payment_status::text IN ('refunded','cancelled') THEN
    RAISE EXCEPTION 'Terminal payment requires manual reconciliation';
  END IF;
  IF p.status::text <> 'paid' OR p.provider_payment_id IS NULL THEN
    UPDATE public.payments SET status='paid', provider_payment_id=p_provider_payment_id WHERE id=p.id;
  END IF;
  -- Record captured funds even on a cancelled order, but never revive its fulfillment.
  IF o.payment_status::text <> 'paid' THEN
    UPDATE public.orders SET payment_status='paid' WHERE id=o.id;
  END IF;
  IF o.status='pending' AND o.fulfillment_status NOT IN ('cancelled','returned','delivered') THEN
    UPDATE public.orders SET status='confirmed' WHERE id=o.id;
  END IF;
  RETURN o.id;
END $$;
REVOKE EXECUTE ON FUNCTION public.bind_razorpay_order(uuid,uuid,text,bigint,text),
  public.settle_razorpay_payment(text,text,bigint,text,text,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bind_razorpay_order(uuid,uuid,text,bigint,text),
  public.settle_razorpay_payment(text,text,bigint,text,text,uuid,uuid) TO service_role;
