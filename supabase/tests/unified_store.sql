-- Disposable database only. Roll back fixtures.
BEGIN;
UPDATE public.digital_store_config SET selling_mode='hybrid';
INSERT INTO auth.users(id,email) VALUES
 ('d0000000-0000-4000-8000-000000000001','digital-a@example.invalid'),
 ('d0000000-0000-4000-8000-000000000002','digital-b@example.invalid');
INSERT INTO public.digital_products(id,slug,title,category,price_paise,published,description) VALUES
 ('d0000000-0000-4000-8000-000000000003','digital-test','Digital fixture','Templates',29900,false,'Test description'),
 ('d0000000-0000-4000-8000-000000000004','digital-hidden','Hidden fixture','Templates',19900,false,'Draft description');
INSERT INTO storage.objects(bucket_id,name) VALUES
 ('digital-files','d0000000-0000-4000-8000-000000000003/e1000000-0000-4000-8000-000000000009.pdf');
INSERT INTO public.digital_assets(product_id,object_path,filename) VALUES
 ('d0000000-0000-4000-8000-000000000003','d0000000-0000-4000-8000-000000000003/e1000000-0000-4000-8000-000000000009.pdf','test.pdf');
UPDATE public.digital_products SET published=true WHERE slug='digital-test';
DO $$ BEGIN
 BEGIN
   UPDATE public.digital_products SET published=true WHERE slug='digital-hidden';
   RAISE EXCEPTION 'Missing file allowed publication';
 EXCEPTION WHEN OTHERS THEN
   IF SQLERRM<>'A published product requires a description, licence and private file' THEN RAISE; END IF;
 END;
END $$;
SET LOCAL ROLE anon;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.digital_products WHERE slug='digital-hidden') THEN RAISE EXCEPTION 'Draft exposed'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.digital_products WHERE slug='digital-test') THEN RAISE EXCEPTION 'Published product hidden'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','d0000000-0000-4000-8000-000000000001',true);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='digital-files') THEN RAISE EXCEPTION 'Unpaid file exposed'; END IF;
 BEGIN
   PERFORM public.digital_begin_order(auth.uid(),'d0000000-0000-4000-8000-000000000003','test');
   RAISE EXCEPTION 'Client created payment order';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
   UPDATE public.digital_orders SET status='paid';
   RAISE EXCEPTION 'Client can mark payment paid';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE service_role;
DO $$
DECLARE a uuid:='d0000000-0000-4000-8000-000000000001';
 p uuid:='d0000000-0000-4000-8000-000000000003'; o uuid;
BEGIN
 o:=public.digital_begin_order(a,p,'test');
 IF public.digital_begin_order(a,p,'test')<>o THEN RAISE EXCEPTION 'Duplicate order'; END IF;
 IF public.digital_bind_order(o,a,'order_digitaltest',29900,'test')<>'order_digitaltest' THEN RAISE EXCEPTION 'Bind failed'; END IF;
 BEGIN
   PERFORM public.digital_settle_order('order_digitaltest','pay_digitaltest',1,'INR','captured','test',o,a);
   RAISE EXCEPTION 'Wrong amount accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'Invalid payment evidence' THEN RAISE; END IF; END;
 BEGIN
   PERFORM public.digital_settle_order('order_digitaltest','pay_digitaltest',29900,'INR','captured','live',o,a);
   RAISE EXCEPTION 'Wrong mode accepted';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'Invalid payment evidence' THEN RAISE; END IF; END;
 PERFORM public.digital_settle_order('order_digitaltest','pay_failure',29900,'INR','failed','test',o,a);
 IF (SELECT status FROM public.digital_orders WHERE id=o)<>'failed' THEN RAISE EXCEPTION 'Failure not persisted'; END IF;
 PERFORM public.digital_settle_order('order_digitaltest','pay_digitaltest',29900,'INR','captured','test',o,a);
 PERFORM public.digital_settle_order('order_digitaltest','pay_digitaltest',29900,'INR','captured','test',o,a);
 PERFORM public.digital_settle_order('order_digitaltest','pay_failure',29900,'INR','failed','test',o,a);
 IF (SELECT status FROM public.digital_orders WHERE id=o)<>'paid' THEN RAISE EXCEPTION 'Paid state regressed'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','d0000000-0000-4000-8000-000000000002',true);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.digital_orders) THEN RAISE EXCEPTION 'Cross-user order leak'; END IF;
 IF EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='digital-files') THEN RAISE EXCEPTION 'Cross-user download leak'; END IF;
END $$;
SELECT set_config('request.jwt.claim.sub','d0000000-0000-4000-8000-000000000001',true);
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='digital-files') THEN RAISE EXCEPTION 'Paid download unavailable'; END IF;
END $$;
RESET ROLE;
UPDATE public.digital_store_config SET selling_mode='physical';
SET LOCAL ROLE anon;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.digital_products WHERE slug='digital-test') THEN RAISE EXCEPTION 'Digital catalogue visible in physical mode'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='digital-files') THEN RAISE EXCEPTION 'Mode switch revoked previous purchase'; END IF;
 BEGIN
   UPDATE public.digital_store_config SET selling_mode='hybrid';
   IF (SELECT selling_mode FROM public.digital_store_config WHERE id) <> 'physical' THEN RAISE EXCEPTION 'Customer changed mode'; END IF;
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
INSERT INTO public.user_roles(user_id,role)
VALUES('d0000000-0000-4000-8000-000000000002','admin') ON CONFLICT DO NOTHING;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','d0000000-0000-4000-8000-000000000002',true);
DO $$ BEGIN
 UPDATE public.digital_store_config SET selling_mode='hybrid';
 IF (SELECT selling_mode FROM public.digital_store_config WHERE id)<>'hybrid' THEN RAISE EXCEPTION 'Admin mode update failed'; END IF;
 BEGIN
   UPDATE public.digital_store_config SET mode='live';
   RAISE EXCEPTION 'Browser can change payment mode';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 UPDATE public.digital_store_config SET selling_mode='physical';
END $$;
RESET ROLE;
SET LOCAL ROLE service_role;
DO $$ BEGIN
 PERFORM public.digital_settle_order('order_digitaltest','pay_digitaltest',29900,'INR','captured','test');
 BEGIN
   PERFORM public.digital_begin_order('d0000000-0000-4000-8000-000000000002','d0000000-0000-4000-8000-000000000003','test');
   RAISE EXCEPTION 'Physical mode allowed digital checkout';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'Digital sales disabled' THEN RAISE; END IF; END;
END $$;
RESET ROLE;
UPDATE public.digital_store_config SET selling_mode='digital';
DO $$ BEGIN
 BEGIN
   INSERT INTO public.orders(user_id,subtotal,shipping,discount_amount,total,currency,shipping_address,payment_method,payment_status,fulfillment_status,status)
   VALUES('d0000000-0000-4000-8000-000000000001',100,0,0,100,'INR','{}','cod','pending','pending','pending');
   RAISE EXCEPTION 'Digital mode allowed physical order';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'Physical sales disabled' THEN RAISE; END IF; END;
END $$;
UPDATE public.digital_store_config SET mode='live';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','d0000000-0000-4000-8000-000000000001',true);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='digital-files') THEN RAISE EXCEPTION 'Test purchase grants live access'; END IF;
END $$;
RESET ROLE;
-- Exercise publication as an authenticated administrator, not a service-role fixture.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','d0000000-0000-4000-8000-000000000002',true);
INSERT INTO public.digital_products(id,slug,title,category,price_paise,description)
 VALUES('d0000000-0000-4000-8000-000000000005','admin-upload-test','Admin upload fixture','Templates',9900,'Test file');
INSERT INTO storage.objects(bucket_id,name) VALUES
 ('digital-files','d0000000-0000-4000-8000-000000000005/e1000000-0000-4000-8000-000000000010.txt');
INSERT INTO public.digital_assets(product_id,object_path,filename) VALUES
 ('d0000000-0000-4000-8000-000000000005','d0000000-0000-4000-8000-000000000005/e1000000-0000-4000-8000-000000000010.txt','fixture.txt')
 ON CONFLICT(product_id) DO UPDATE SET object_path=excluded.object_path,filename=excluded.filename;
UPDATE public.digital_products SET published=true WHERE slug='admin-upload-test';
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.digital_products WHERE slug='admin-upload-test' AND published) THEN
   RAISE EXCEPTION 'Admin publication failed';
 END IF;
END $$;
RESET ROLE;
-- Six directed transitions, using actual authenticated roles.
RESET ROLE;
UPDATE public.digital_store_config SET mode='test',selling_mode='physical';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','d0000000-0000-4000-8000-000000000002',true);
DO $$
DECLARE step record;
BEGIN
 FOR step IN SELECT * FROM (VALUES
   ('physical','digital'),('digital','hybrid'),('hybrid','physical'),
   ('physical','hybrid'),('hybrid','digital'),('digital','physical')
 ) AS transitions(source,target)
 LOOP
   IF (SELECT selling_mode FROM public.digital_store_config WHERE id)<>step.source THEN
     RAISE EXCEPTION 'Wrong starting mode: %',step.source;
   END IF;
   UPDATE public.digital_store_config SET selling_mode=step.target WHERE id;
   IF NOT FOUND OR (SELECT selling_mode FROM public.digital_store_config WHERE id)<>step.target THEN
     RAISE EXCEPTION 'Mode transition failed: % -> %',step.source,step.target;
   END IF;
   PERFORM set_config('request.jwt.claim.sub','d0000000-0000-4000-8000-000000000001',true);
   UPDATE public.digital_store_config SET selling_mode=step.source WHERE id;
   IF FOUND THEN RAISE EXCEPTION 'Customer changed mode'; END IF;
   IF (SELECT selling_mode FROM public.digital_store_config WHERE id)<>step.target THEN
     RAISE EXCEPTION 'Mode was not persisted';
   END IF;
   IF (SELECT EXISTS(SELECT 1 FROM public.digital_products WHERE slug='digital-test')) IS DISTINCT FROM (step.target IN ('digital','hybrid')) THEN
     RAISE EXCEPTION 'Digital catalogue gate failed in %',step.target;
   END IF;
   IF NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='digital-files' AND name='d0000000-0000-4000-8000-000000000003/e1000000-0000-4000-8000-000000000009.pdf') THEN
     RAISE EXCEPTION 'Existing download revoked in %',step.target;
   END IF;
   PERFORM set_config('request.jwt.claim.sub','d0000000-0000-4000-8000-000000000002',true);
   RAISE NOTICE 'Verified transition % -> %',step.source,step.target;
 END LOOP;
END $$;
RESET ROLE;
ROLLBACK;
