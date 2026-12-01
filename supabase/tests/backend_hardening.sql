-- Run ONLY against a disposable local Supabase database, after all migrations.
-- All fixture data and the failure-injection trigger roll back.
BEGIN;
INSERT INTO auth.users(id,email) VALUES
  ('f0000000-0000-4000-8000-000000000001','hardening-a@example.invalid'),
  ('f0000000-0000-4000-8000-000000000002','hardening-b@example.invalid');
INSERT INTO public.products(id,name,slug,price,mrp,stock,is_active)
  VALUES('f0000000-0000-4000-8000-000000000003','Hardening fixture','hardening-fixture',100,120,10,true);
INSERT INTO public.cart_items(user_id,product_id,quantity) VALUES
  ('f0000000-0000-4000-8000-000000000001','f0000000-0000-4000-8000-000000000003',2),
  ('f0000000-0000-4000-8000-000000000002','f0000000-0000-4000-8000-000000000003',1);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','f0000000-0000-4000-8000-000000000001',true);
DO $$
DECLARE
  a uuid := 'f0000000-0000-4000-8000-000000000001';
  b uuid := 'f0000000-0000-4000-8000-000000000002';
  product uuid := 'f0000000-0000-4000-8000-000000000003';
  addr jsonb := '{"full_name":"Test User","phone":"9999999999","line1":"Test Road","city":"Test City","state":"Test State","pincode":"123456"}';
  items jsonb := jsonb_build_array(jsonb_build_object('product_id',product,'variant_id',NULL,'quantity',2,'price',1));
  oid uuid;
  n int;
BEGIN
  IF EXISTS(SELECT 1 FROM public.cart_items WHERE user_id=b) THEN RAISE EXCEPTION 'Cross-user cart read'; END IF;
  UPDATE public.cart_items SET quantity=5 WHERE user_id=b;
  GET DIAGNOSTICS n=ROW_COUNT;
  IF n<>0 THEN RAISE EXCEPTION 'Cross-user cart update'; END IF;
  DELETE FROM public.cart_items WHERE user_id=b;
  GET DIAGNOSTICS n=ROW_COUNT;
  IF n<>0 THEN RAISE EXCEPTION 'Cross-user cart delete'; END IF;
  BEGIN PERFORM * FROM public.validate_cart(b); RAISE EXCEPTION 'Cross-user validate_cart accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM * FROM public.validate_coupon('WELCOME10',b,200); RAISE EXCEPTION 'Cross-user coupon accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.create_order_with_stock_check(b,items,addr,'online'); RAISE EXCEPTION 'Cross-user order accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.create_order_with_stock_check(a,jsonb_set(items,'{0,quantity}','99'),addr,'online');
    RAISE EXCEPTION 'Forged cart accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'Cart changed; refresh checkout' THEN RAISE; END IF;
  END;
  IF (SELECT count(*) FROM public.validate_cart(a))<>1 THEN RAISE EXCEPTION 'Own cart unavailable'; END IF;
  oid := public.create_order_with_stock_check(a,items,addr,'online',NULL,'spoofed@example.invalid');
  PERFORM set_config('gully.test_order',oid::text,true);
  IF NOT EXISTS(SELECT 1 FROM public.orders WHERE id=oid AND user_id=a AND subtotal=200
      AND customer_email='hardening-a@example.invalid') THEN RAISE EXCEPTION 'Order not server-authoritative'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.order_items WHERE order_id=oid AND quantity=2 AND price=100 AND unit_price=100) THEN
    RAISE EXCEPTION 'Order price not authoritative'; END IF;
  IF EXISTS(SELECT 1 FROM public.cart_items WHERE user_id=a) THEN RAISE EXCEPTION 'Own cart not cleared'; END IF;
  BEGIN
    PERFORM public.bind_razorpay_order(oid,a,'order_test123',100,'INR');
    RAISE EXCEPTION 'Authenticated binding allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.settle_razorpay_payment('order_test123','pay_test123',100,'INR','captured',oid,a);
    RAISE EXCEPTION 'Authenticated settlement allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;

SELECT set_config('request.jwt.claim.sub','f0000000-0000-4000-8000-000000000002',true);
DO $$
DECLARE oid uuid := current_setting('gully.test_order')::uuid;
BEGIN
  IF EXISTS(SELECT 1 FROM public.orders WHERE id=oid) THEN RAISE EXCEPTION 'Cross-user order read'; END IF;
  IF EXISTS(SELECT 1 FROM public.order_items WHERE order_id=oid) THEN RAISE EXCEPTION 'Cross-user order item read'; END IF;
  IF (SELECT count(*) FROM public.validate_cart(auth.uid()))<>1 THEN RAISE EXCEPTION 'Other cart was modified'; END IF;
  BEGIN
    INSERT INTO public.return_requests(user_id,order_id,reason) VALUES(auth.uid(),oid,'forged');
    RAISE EXCEPTION 'Cross-user return allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO public.referrals(referrer_id,referred_user_id)
      VALUES(auth.uid(),'f0000000-0000-4000-8000-000000000001');
    RAISE EXCEPTION 'Untrusted referral allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;

-- Add a failure after the payment row update, proving the whole settlement rolls back.
CREATE FUNCTION public.gully_test_fail_order_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.payment_status::text='paid' THEN RAISE EXCEPTION 'Injected persistence failure'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER gully_test_fail_order_update BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.gully_test_fail_order_update();

SET LOCAL ROLE service_role;
DO $$
DECLARE oid uuid := current_setting('gully.test_order')::uuid;
  owner uuid := 'f0000000-0000-4000-8000-000000000001';
  amount bigint;
BEGIN
  SELECT (total*100)::bigint INTO amount FROM public.orders WHERE id=oid;
  IF public.bind_razorpay_order(oid,owner,'order_test123',amount,'INR') <> 'order_test123' THEN RAISE EXCEPTION 'Binding failed'; END IF;
  IF public.bind_razorpay_order(oid,owner,'order_racer',amount,'INR') <> 'order_test123' THEN RAISE EXCEPTION 'Noncanonical binding'; END IF;
  BEGIN
    PERFORM public.settle_razorpay_payment('order_test123','pay_test123',amount-1,'INR','captured',oid,owner);
    RAISE EXCEPTION 'Underpayment accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'Payment amount, currency or mapping mismatch' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.settle_razorpay_payment('order_test123','pay_test123',amount,'USD','captured',oid,owner);
    RAISE EXCEPTION 'Currency mismatch accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'Payment amount, currency or mapping mismatch' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.settle_razorpay_payment('order_test123','pay_test123',amount,'INR','authorized',oid,owner);
    RAISE EXCEPTION 'Authorized-only accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'Invalid payment evidence' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.settle_razorpay_payment('order_test123','pay_test123',amount,'INR','captured',oid,
      'f0000000-0000-4000-8000-000000000002');
    RAISE EXCEPTION 'Cross-user settlement accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'Payment ownership or method mismatch' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.settle_razorpay_payment('order_test123','pay_test123',amount,'INR','captured',oid,owner);
    RAISE EXCEPTION 'Failure injection did not occur';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'Injected persistence failure' THEN RAISE; END IF;
  END;
  IF NOT EXISTS(SELECT 1 FROM public.payments WHERE order_id=oid AND status::text='pending' AND provider_payment_id IS NULL)
    OR NOT EXISTS(SELECT 1 FROM public.orders WHERE id=oid AND payment_status::text='pending') THEN
    RAISE EXCEPTION 'Non-atomic settlement';
  END IF;
END $$;
RESET ROLE;
DROP TRIGGER gully_test_fail_order_update ON public.orders;
DROP FUNCTION public.gully_test_fail_order_update();

SET LOCAL ROLE service_role;
DO $$
DECLARE oid uuid := current_setting('gully.test_order')::uuid; amount bigint; count_before bigint;
BEGIN
  SELECT (total*100)::bigint INTO amount FROM public.orders WHERE id=oid;
  PERFORM public.settle_razorpay_payment('order_test123','pay_test123',amount,'INR','captured');
  IF NOT EXISTS(SELECT 1 FROM public.payments WHERE order_id=oid AND status::text='paid' AND provider_payment_id='pay_test123')
    OR NOT EXISTS(SELECT 1 FROM public.orders WHERE id=oid AND payment_status::text='paid' AND status='confirmed') THEN
    RAISE EXCEPTION 'Retry did not complete settlement';
  END IF;
  SELECT count(*) INTO count_before FROM public.order_notifications WHERE order_id=oid;
  PERFORM public.settle_razorpay_payment('order_test123','pay_test123',amount,'INR','captured');
  PERFORM public.settle_razorpay_payment('order_test123','pay_failed',amount,'INR','failed');
  IF (SELECT count(*) FROM public.order_notifications WHERE order_id=oid)<>count_before
    OR NOT EXISTS(SELECT 1 FROM public.orders WHERE id=oid AND payment_status::text='paid') THEN
    RAISE EXCEPTION 'Duplicate or late failure corrupted payment';
  END IF;
  INSERT INTO public.refund_transactions(order_id,amount,method) VALUES(oid,1,'original');
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','f0000000-0000-4000-8000-000000000002',true);
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM public.refund_transactions WHERE order_id=current_setting('gully.test_order')::uuid)
    THEN RAISE EXCEPTION 'Cross-user refund disclosure'; END IF;
END $$;
SELECT set_config('request.jwt.claim.sub','f0000000-0000-4000-8000-000000000001',true);
DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.refund_transactions WHERE order_id=current_setting('gully.test_order')::uuid)
    THEN RAISE EXCEPTION 'Owner cannot read refund'; END IF;
END $$;
RESET ROLE;
-- Verify caller-RLS views and column-limited notification updates.
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname IN ('category_product_counts','low_stock_products')
      AND NOT COALESCE(c.reloptions @> ARRAY['security_invoker=true'],false)) THEN
    RAISE EXCEPTION 'View bypasses caller RLS';
  END IF;
  IF has_table_privilege('anon','public.low_stock_products','SELECT') THEN
    RAISE EXCEPTION 'Anonymous inventory view access';
  END IF;
  IF has_column_privilege('authenticated','public.delivery_notifications','message','UPDATE')
    OR NOT has_column_privilege('authenticated','public.delivery_notifications','read_at','UPDATE') THEN
    RAISE EXCEPTION 'Incorrect notification update privileges';
  END IF;
END $$;
INSERT INTO public.delivery_notifications(order_id,user_id,event_type,title,message)
  VALUES(current_setting('gully.test_order')::uuid,'f0000000-0000-4000-8000-000000000001','shipped','Test','Test');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','f0000000-0000-4000-8000-000000000002',true);
DO $$ BEGIN
  UPDATE public.delivery_notifications SET read_at=now() WHERE order_id=current_setting('gully.test_order')::uuid;
  IF FOUND THEN RAISE EXCEPTION 'Cross-user notification update'; END IF;
END $$;
SELECT set_config('request.jwt.claim.sub','f0000000-0000-4000-8000-000000000001',true);
DO $$ BEGIN
  UPDATE public.delivery_notifications SET read_at=now() WHERE order_id=current_setting('gully.test_order')::uuid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Owner cannot mark notification read'; END IF;
END $$;
RESET ROLE;
-- COD minimum is authoritative and failed checkout must not consume stock or cart.
UPDATE public.shipping_config SET cod_min_order_value=10000 WHERE is_active;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','f0000000-0000-4000-8000-000000000002',true);
DO $$
DECLARE product uuid:='f0000000-0000-4000-8000-000000000003'; before_stock integer;
BEGIN
 SELECT stock INTO before_stock FROM public.products WHERE id=product;
 BEGIN
   PERFORM public.create_order_with_stock_check(auth.uid(),
    jsonb_build_array(jsonb_build_object('product_id',product,'variant_id',NULL,'quantity',1)),
    '{"full_name":"Test User","phone":"9999999999","line1":"Test Road","city":"Test City","state":"Test State","pincode":"123456"}','cod');
   RAISE EXCEPTION 'COD below minimum accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'Cart is below the minimum COD subtotal' THEN RAISE; END IF; END;
 IF (SELECT stock FROM public.products WHERE id=product)<>before_stock OR
    NOT EXISTS(SELECT 1 FROM public.cart_items WHERE user_id=auth.uid() AND product_id=product AND quantity=1)
    THEN RAISE EXCEPTION 'Failed COD changed cart or stock'; END IF;
END $$;
RESET ROLE;
ROLLBACK;
