DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id='e1000000-0000-4000-8000-000000000001')
 OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE id='e1000000-0000-4000-8000-000000000001')
 OR NOT EXISTS(SELECT 1 FROM public.products WHERE id='e1000000-0000-4000-8000-000000000002' AND price=120 AND stock=9 AND product_type='physical')
 OR NOT EXISTS(SELECT 1 FROM public.orders WHERE id='e1000000-0000-4000-8000-000000000003' AND total=240)
 OR NOT EXISTS(SELECT 1 FROM public.order_items WHERE order_id='e1000000-0000-4000-8000-000000000003' AND price=120 AND unit_price=120 AND quantity=2 AND total=240)
 OR NOT EXISTS(SELECT 1 FROM public.cart_items WHERE user_id='e1000000-0000-4000-8000-000000000001' AND quantity=1)
 OR NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='product-images' AND name='legacy-fixture.jpg')
 THEN RAISE EXCEPTION 'Legacy data preservation check failed'; END IF;
 IF (SELECT selling_mode FROM public.digital_store_config WHERE id)<>'physical'
 OR (SELECT mode FROM public.digital_store_config WHERE id)<>'test'
 THEN RAISE EXCEPTION 'Unexpected initial mode'; END IF;
END $$;
-- Remove synthetic legacy cart so unrelated regression tests retain their isolation.
-- Everything else remains to exercise coexistence of pre-existing records.
