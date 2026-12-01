-- Synthetic legacy data; no hosted customer data.
INSERT INTO auth.users(id,email) VALUES('e1000000-0000-4000-8000-000000000001','legacy@example.invalid');
INSERT INTO public.products(id,name,slug,price,stock,is_active) VALUES
 ('e1000000-0000-4000-8000-000000000002','Legacy product','legacy-product',120,9,true);
INSERT INTO public.orders(id,user_id,subtotal,shipping,total,shipping_address,payment_method)
 VALUES('e1000000-0000-4000-8000-000000000003','e1000000-0000-4000-8000-000000000001',240,0,240,'{}','cod');
INSERT INTO public.order_items(order_id,product_id,product_name,price,quantity)
 VALUES('e1000000-0000-4000-8000-000000000003','e1000000-0000-4000-8000-000000000002','Legacy product',120,2);
INSERT INTO public.cart_items(user_id,product_id,quantity)
 VALUES('e1000000-0000-4000-8000-000000000001','e1000000-0000-4000-8000-000000000002',1);
INSERT INTO storage.objects(bucket_id,name) VALUES('product-images','legacy-fixture.jpg');
