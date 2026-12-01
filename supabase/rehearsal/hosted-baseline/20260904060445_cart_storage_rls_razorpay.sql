-- Disposable rehearsal fixture derived from recorded hosted DDL, not a production migration.
-- Migration 8
ALTER TABLE public.cart_items
    DROP CONSTRAINT IF EXISTS cart_items_user_id_product_id_key;

ALTER TABLE public.cart_items
    ADD CONSTRAINT cart_items_user_product_variant_unique
    UNIQUE (user_id, product_id, variant_id);

ALTER TABLE public.wishlist_items
    DROP CONSTRAINT IF EXISTS wishlist_items_user_id_product_id_key;

ALTER TABLE public.wishlist_items
    ADD CONSTRAINT wishlist_items_user_product_variant_unique
    UNIQUE (user_id, product_id, variant_id);

ALTER TABLE public.wishlist_items
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Migration 9 (Storage bucket)
INSERT INTO storage.buckets (id, name, public, created_at, updated_at)
VALUES ('product-images', 'product-images', true, now(), now())
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Public read product images" ON storage.objects;
CREATE POLICY "Public read product images"
ON storage.objects FOR SELECT
TO anon, authenticated
USING (bucket_id = 'product-images');

DROP POLICY IF EXISTS "Admins upload product images" ON storage.objects;
CREATE POLICY "Admins upload product images"
ON storage.objects FOR INSERT
TO authenticated
WITH CHECK (
    bucket_id = 'product-images'
    AND public.has_role(auth.uid(), 'admin')
);

DROP POLICY IF EXISTS "Admins update own product images" ON storage.objects;
CREATE POLICY "Admins update own product images"
ON storage.objects FOR UPDATE
TO authenticated
USING (
    bucket_id = 'product-images'
    AND public.has_role(auth.uid(), 'admin')
)
WITH CHECK (
    bucket_id = 'product-images'
    AND public.has_role(auth.uid(), 'admin')
);

DROP POLICY IF EXISTS "Admins delete own product images" ON storage.objects;
CREATE POLICY "Admins delete own product images"
ON storage.objects FOR DELETE
TO authenticated
USING (
    bucket_id = 'product-images'
    AND public.has_role(auth.uid(), 'admin')
);

-- Migration 10
DROP POLICY IF EXISTS "Admins update order items" ON public.order_items;
CREATE POLICY "Admins update order items" ON public.order_items
  FOR UPDATE TO authenticated
  USING  (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

DROP POLICY IF EXISTS "Admins update payments" ON public.payments;
CREATE POLICY "Admins update payments" ON public.payments
  FOR UPDATE TO authenticated
  USING  (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- Migration 11
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_unique_razorpay_order
  ON public.payments(provider_order_id)
  WHERE provider_order_id IS NOT NULL;

DROP POLICY IF EXISTS "Users update own payments" ON public.payments;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_pending_per_order
  ON public.payments(order_id, provider)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_orders_user_created ON public.orders(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_order_status ON public.payments(order_id, status);

