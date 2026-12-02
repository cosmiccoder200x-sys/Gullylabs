-- Disposable rehearsal fixture derived from recorded hosted DDL, not a production migration.
-- Migration 12: Product Discovery
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_products_name_trgm ON public.products USING gin (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_products_description_trgm ON public.products USING gin (description gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_products_sku_trgm ON public.products USING gin (sku gin_trgm_ops) WHERE sku IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_products_search_trgm ON public.products USING gin ((coalesce(name,'') || ' ' || coalesce(description,'')) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_products_price_active ON public.products (price) WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_products_stock_active ON public.products (stock) WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_products_featured_active ON public.products (is_featured) WHERE is_active = true AND is_featured = true;
CREATE INDEX IF NOT EXISTS idx_products_category_active ON public.products (category_id) WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_products_created_active ON public.products (created_at DESC) WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_products_price_asc_active ON public.products (price ASC) WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_products_price_desc_active ON public.products (price DESC) WHERE is_active = true;

CREATE OR REPLACE VIEW public.category_product_counts AS
SELECT
  c.id, c.name, c.slug, c.description, c.image_url, c.sort_order, c.is_active,
  COUNT(p.id) AS product_count
FROM public.categories c
LEFT JOIN public.products p ON p.category_id = c.id AND p.is_active = true
GROUP BY c.id;

GRANT SELECT ON public.category_product_counts TO anon, authenticated;

-- Migration 13: Fulfillment Pipeline
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_forwarding_status_check') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_forwarding_status_check CHECK (forwarding_status IN ('pending','forwarded','failed','manual'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_orders_forwarding_status ON public.orders (forwarding_status);
CREATE INDEX IF NOT EXISTS idx_orders_supplier_id ON public.orders (supplier_id) WHERE supplier_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_forwarded_at ON public.orders (forwarded_at DESC) WHERE forwarded_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_products_low_stock ON public.products (stock) WHERE is_active = true AND stock <= 5;

CREATE OR REPLACE VIEW public.low_stock_products AS
SELECT id, name, slug, stock, sku, supplier_id
FROM public.products
WHERE is_active = true AND stock <= 5
ORDER BY stock ASC;

GRANT SELECT ON public.low_stock_products TO authenticated;

CREATE OR REPLACE FUNCTION public.auto_bump_fulfillment_on_tracking()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.tracking_carrier IS NOT NULL AND NEW.tracking_number IS NOT NULL
     AND NEW.fulfillment_status IN ('pending','processing','packed')
  THEN
    NEW.fulfillment_status := 'shipped';
    IF NEW.status = 'pending' OR NEW.status = 'confirmed' THEN
      NEW.status := 'shipped';
    END IF;
  END IF;
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS trg_auto_bump_fulfillment ON public.orders;
CREATE TRIGGER trg_auto_bump_fulfillment
  BEFORE UPDATE OF tracking_carrier, tracking_number ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.auto_bump_fulfillment_on_tracking();

-- Migration 14: Reviews & Ratings
CREATE TABLE IF NOT EXISTS public.reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  review_text TEXT NOT NULL CHECK (char_length(review_text) BETWEEN 5 AND 2000),
  verified_purchase BOOLEAN NOT NULL DEFAULT false,
  is_visible BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, product_id)
);

ALTER TABLE public.reviews ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Public read visible reviews" ON public.reviews;
CREATE POLICY "Public read visible reviews" ON public.reviews FOR SELECT TO anon, authenticated USING (is_visible = true);
DROP POLICY IF EXISTS "Users read own reviews" ON public.reviews;
CREATE POLICY "Users read own reviews" ON public.reviews FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS "Users create own reviews" ON public.reviews;
CREATE POLICY "Users create own reviews" ON public.reviews FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS "Users update own reviews" ON public.reviews;
CREATE POLICY "Users update own reviews" ON public.reviews FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS "Users delete own reviews" ON public.reviews;
CREATE POLICY "Users delete own reviews" ON public.reviews FOR DELETE TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS "Admins manage reviews" ON public.reviews;
CREATE POLICY "Admins manage reviews" ON public.reviews FOR ALL TO authenticated USING (public.has_role(auth.uid(), 'admin')) WITH CHECK (public.has_role(auth.uid(), 'admin'));

GRANT SELECT ON public.reviews TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.reviews TO authenticated;
GRANT ALL ON public.reviews TO service_role;

CREATE INDEX IF NOT EXISTS idx_reviews_product ON public.reviews(product_id);
CREATE INDEX IF NOT EXISTS idx_reviews_product_visible ON public.reviews(product_id) WHERE is_visible = true;
CREATE INDEX IF NOT EXISTS idx_reviews_user ON public.reviews(user_id);
CREATE INDEX IF NOT EXISTS idx_reviews_rating ON public.reviews(rating);
CREATE INDEX IF NOT EXISTS idx_reviews_created ON public.reviews(created_at DESC);

CREATE TRIGGER reviews_updated BEFORE UPDATE ON public.reviews
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE FUNCTION public.set_verified_purchase()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_verified BOOLEAN := false; v_order_id UUID;
BEGIN
  IF NEW.order_id IS NOT NULL THEN
    SELECT true INTO v_verified FROM public.orders o JOIN public.order_items oi ON oi.order_id = o.id
    WHERE o.id = NEW.order_id AND o.user_id = NEW.user_id AND oi.product_id = NEW.product_id AND o.status <> 'cancelled' LIMIT 1;
    IF v_verified THEN NEW.verified_purchase := true; RETURN NEW; END IF;
  END IF;
  SELECT o.id INTO v_order_id FROM public.orders o JOIN public.order_items oi ON oi.order_id = o.id
  WHERE o.user_id = NEW.user_id AND oi.product_id = NEW.product_id AND o.status <> 'cancelled'
  ORDER BY o.created_at DESC LIMIT 1;
  IF v_order_id IS NOT NULL THEN NEW.verified_purchase := true; NEW.order_id := v_order_id; ELSE NEW.verified_purchase := false; IF NEW.order_id IS NOT NULL THEN NEW.order_id := NULL; END IF; END IF;
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS trg_set_verified_purchase ON public.reviews;
CREATE TRIGGER trg_set_verified_purchase BEFORE INSERT OR UPDATE OF product_id, user_id, order_id ON public.reviews
  FOR EACH ROW EXECUTE FUNCTION public.set_verified_purchase();

CREATE OR REPLACE FUNCTION public.prevent_verified_tamper()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.verified_purchase IS DISTINCT FROM OLD.verified_purchase AND NOT public.has_role(auth.uid(), 'admin') THEN
    NEW.verified_purchase := OLD.verified_purchase;
  END IF;
  IF NEW.is_visible IS DISTINCT FROM OLD.is_visible AND NOT public.has_role(auth.uid(), 'admin') THEN
    NEW.is_visible := OLD.is_visible;
  END IF;
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS trg_prevent_verified_tamper ON public.reviews;
CREATE TRIGGER trg_prevent_verified_tamper BEFORE UPDATE ON public.reviews
  FOR EACH ROW EXECUTE FUNCTION public.prevent_verified_tamper();

CREATE OR REPLACE FUNCTION public.refresh_product_rating()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_product_id UUID; v_avg NUMERIC; v_cnt INT;
BEGIN
  v_product_id := COALESCE(NEW.product_id, OLD.product_id);
  SELECT ROUND(AVG(rating)::numeric, 1), COUNT(*)::int INTO v_avg, v_cnt
  FROM public.reviews WHERE product_id = v_product_id AND is_visible = true;
  UPDATE public.products SET rating = COALESCE(v_avg, rating), review_count = v_cnt, updated_at = now() WHERE id = v_product_id;
  RETURN COALESCE(NEW, OLD);
END; $$;

DROP TRIGGER IF EXISTS trg_refresh_rating_insert ON public.reviews;
CREATE TRIGGER trg_refresh_rating_insert AFTER INSERT ON public.reviews FOR EACH ROW EXECUTE FUNCTION public.refresh_product_rating();
DROP TRIGGER IF EXISTS trg_refresh_rating_update ON public.reviews;
CREATE TRIGGER trg_refresh_rating_update AFTER UPDATE ON public.reviews FOR EACH ROW EXECUTE FUNCTION public.refresh_product_rating();
DROP TRIGGER IF EXISTS trg_refresh_rating_delete ON public.reviews;
CREATE TRIGGER trg_refresh_rating_delete AFTER DELETE ON public.reviews FOR EACH ROW EXECUTE FUNCTION public.refresh_product_rating();

-- Migration 15: Coupons & Shipping
ALTER TABLE public.coupons ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE public.coupons ADD COLUMN IF NOT EXISTS maximum_discount NUMERIC(10,2);
ALTER TABLE public.coupons ADD COLUMN IF NOT EXISTS per_user_limit INT;
ALTER TABLE public.coupons ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.shipping_config (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  base_shipping_charge NUMERIC(10,2) NOT NULL DEFAULT 79 CHECK (base_shipping_charge >= 0),
  free_shipping_threshold NUMERIC(10,2) NOT NULL DEFAULT 999 CHECK (free_shipping_threshold >= 0),
  cod_min_order_value NUMERIC(10,2) DEFAULT 0 CHECK (cod_min_order_value >= 0),
  pincode_restrictions JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.shipping_config ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Public read shipping config" ON public.shipping_config;
CREATE POLICY "Public read shipping config" ON public.shipping_config FOR SELECT TO anon, authenticated USING (is_active = true);
DROP POLICY IF EXISTS "Admins manage shipping config" ON public.shipping_config;
CREATE POLICY "Admins manage shipping config" ON public.shipping_config FOR ALL TO authenticated USING (public.has_role(auth.uid(),'admin')) WITH CHECK (public.has_role(auth.uid(),'admin'));
GRANT SELECT ON public.shipping_config TO anon, authenticated;
GRANT ALL ON public.shipping_config TO service_role;

CREATE TRIGGER shipping_config_updated BEFORE UPDATE ON public.shipping_config FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

INSERT INTO public.shipping_config (base_shipping_charge, free_shipping_threshold, is_active)
SELECT 79, 999, true WHERE NOT EXISTS (SELECT 1 FROM public.shipping_config WHERE is_active = true);

CREATE OR REPLACE FUNCTION public.calculate_shipping(p_subtotal NUMERIC)
RETURNS NUMERIC LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_base NUMERIC; v_threshold NUMERIC;
BEGIN
  SELECT base_shipping_charge, free_shipping_threshold INTO v_base, v_threshold FROM public.shipping_config WHERE is_active = true ORDER BY updated_at DESC LIMIT 1;
  IF v_base IS NULL THEN v_base := 79; v_threshold := 999; END IF;
  IF p_subtotal IS NULL OR p_subtotal = 0 THEN RETURN 0; END IF;
  IF p_subtotal >= v_threshold THEN RETURN 0; END IF;
  RETURN v_base;
END; $$;
GRANT EXECUTE ON FUNCTION public.calculate_shipping(NUMERIC) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.validate_coupon(p_code TEXT, p_user_id UUID, p_subtotal NUMERIC)
RETURNS TABLE (discount NUMERIC, error TEXT, coupon_id UUID, coupon_code TEXT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_coupon RECORD; v_discount NUMERIC := 0; v_user_count INT := 0;
BEGIN
  IF p_code IS NULL OR trim(p_code) = '' THEN RETURN QUERY SELECT 0::NUMERIC, 'No coupon'::TEXT, NULL::UUID, NULL::TEXT; RETURN; END IF;
  SELECT * INTO v_coupon FROM public.coupons WHERE code = upper(trim(p_code)) LIMIT 1;
  IF NOT FOUND THEN RETURN QUERY SELECT 0::NUMERIC, 'Invalid coupon'::TEXT, NULL::UUID, upper(trim(p_code))::TEXT; RETURN; END IF;
  IF NOT v_coupon.is_active THEN RETURN QUERY SELECT 0::NUMERIC, 'Coupon disabled'::TEXT, v_coupon.id, v_coupon.code; RETURN; END IF;
  IF v_coupon.starts_at IS NOT NULL AND now() < v_coupon.starts_at THEN RETURN QUERY SELECT 0::NUMERIC, 'Coupon not yet active'::TEXT, v_coupon.id, v_coupon.code; RETURN; END IF;
  IF v_coupon.expires_at IS NOT NULL AND now() > v_coupon.expires_at THEN RETURN QUERY SELECT 0::NUMERIC, 'Coupon expired'::TEXT, v_coupon.id, v_coupon.code; RETURN; END IF;
  IF v_coupon.max_uses IS NOT NULL AND v_coupon.used_count >= v_coupon.max_uses THEN RETURN QUERY SELECT 0::NUMERIC, 'Coupon usage limit reached'::TEXT, v_coupon.id, v_coupon.code; RETURN; END IF;
  IF p_user_id IS NOT NULL AND v_coupon.per_user_limit IS NOT NULL THEN
    SELECT COUNT(*)::int INTO v_user_count FROM public.orders WHERE coupon_code = v_coupon.code AND user_id = p_user_id AND status <> 'cancelled';
    IF v_user_count >= v_coupon.per_user_limit THEN RETURN QUERY SELECT 0::NUMERIC, 'You have already used this coupon'::TEXT, v_coupon.id, v_coupon.code; RETURN; END IF;
  END IF;
  IF v_coupon.min_order_total IS NOT NULL AND COALESCE(p_subtotal,0) < v_coupon.min_order_total THEN RETURN QUERY SELECT 0::NUMERIC, format('Minimum order %s required', v_coupon.min_order_total)::TEXT, v_coupon.id, v_coupon.code; RETURN; END IF;
  IF v_coupon.discount_type = 'percent' THEN
    v_discount := round(COALESCE(p_subtotal,0) * v_coupon.discount_value / 100, 2);
    IF v_coupon.maximum_discount IS NOT NULL AND v_discount > v_coupon.maximum_discount THEN v_discount := v_coupon.maximum_discount; END IF;
  ELSE
    v_discount := LEAST(v_coupon.discount_value, COALESCE(p_subtotal,0));
  END IF;
  IF v_discount < 0 THEN v_discount := 0; END IF;
  RETURN QUERY SELECT v_discount, NULL::TEXT, v_coupon.id, v_coupon.code;
END; $$;
GRANT EXECUTE ON FUNCTION public.validate_coupon(TEXT, UUID, NUMERIC) TO anon, authenticated, service_role;

-- Migration 16: App Config & Analytics
CREATE TABLE IF NOT EXISTS public.app_config (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.app_config ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Public read app_config" ON public.app_config;
CREATE POLICY "Public read app_config" ON public.app_config FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS "Admins manage app_config" ON public.app_config;
CREATE POLICY "Admins manage app_config" ON public.app_config FOR ALL TO authenticated USING (public.has_role(auth.uid(),'admin')) WITH CHECK (public.has_role(auth.uid(),'admin'));
GRANT SELECT ON public.app_config TO anon, authenticated;
GRANT ALL ON public.app_config TO service_role;

CREATE TRIGGER app_config_updated BEFORE UPDATE ON public.app_config FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

INSERT INTO public.app_config (key, value) VALUES ('low_stock_threshold', '5'::jsonb) ON CONFLICT (key) DO NOTHING;

CREATE INDEX IF NOT EXISTS idx_orders_created_range ON public.orders(created_at);
CREATE INDEX IF NOT EXISTS idx_orders_payment_method ON public.orders(payment_method);
CREATE INDEX IF NOT EXISTS idx_order_items_product_order ON public.order_items(product_id, order_id);
CREATE INDEX IF NOT EXISTS idx_profiles_created ON public.profiles(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_variants_sku_trgm ON public.product_variants USING gin (sku gin_trgm_ops) WHERE sku IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_variants_stock ON public.product_variants(stock);

-- Migration 17: Contact Messages
CREATE TABLE IF NOT EXISTS public.contact_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 100),
  email TEXT NOT NULL CHECK (char_length(email) BETWEEN 5 AND 320),
  message TEXT NOT NULL CHECK (char_length(message) BETWEEN 10 AND 5000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.contact_messages ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Anyone can submit contact message" ON public.contact_messages;
CREATE POLICY "Anyone can submit contact message" ON public.contact_messages FOR INSERT TO anon, authenticated WITH CHECK (true);
DROP POLICY IF EXISTS "Admins read contact messages" ON public.contact_messages;
CREATE POLICY "Admins read contact messages" ON public.contact_messages FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));
GRANT INSERT ON public.contact_messages TO anon, authenticated;
GRANT SELECT ON public.contact_messages TO authenticated;
GRANT ALL ON public.contact_messages TO service_role;
CREATE INDEX IF NOT EXISTS idx_contact_messages_created ON public.contact_messages(created_at DESC);

-- Migration 18: QA Critical Fixes
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='product_variants_stock_check') THEN
    ALTER TABLE public.product_variants ADD CONSTRAINT product_variants_stock_check CHECK (stock >= 0);
  END IF;
END $$;

DROP INDEX IF EXISTS uq_cart_user_product_variant_nulls;
CREATE UNIQUE INDEX IF NOT EXISTS uq_cart_user_product_variant_nulls ON public.cart_items (user_id, product_id, variant_id) NULLS NOT DISTINCT;

DROP INDEX IF EXISTS uq_wishlist_user_product_variant_nulls;
CREATE UNIQUE INDEX IF NOT EXISTS uq_wishlist_user_product_variant_nulls ON public.wishlist_items (user_id, product_id, variant_id) NULLS NOT DISTINCT;

CREATE OR REPLACE FUNCTION public.create_order_with_stock_check(
    p_user_id UUID,
    p_items JSONB,
    p_shipping_address JSONB,
    p_payment_method TEXT DEFAULT 'cod',
    p_coupon_code TEXT DEFAULT NULL,
    p_customer_email TEXT DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_order_id UUID; v_subtotal NUMERIC(10,2) := 0; v_shipping NUMERIC(10,2) := 0; v_discount NUMERIC(10,2) := 0; v_total NUMERIC(10,2);
    v_item RECORD; v_variant_id UUID; v_requested_qty INT; v_stock INT; v_unit_price NUMERIC(10,2); v_mrp NUMERIC(10,2);
    v_product_name TEXT; v_product_image TEXT; v_variant_label TEXT; v_product_id UUID;
    v_coupon TEXT; v_coupon_discount NUMERIC; v_coupon_err TEXT; v_coupon_id UUID;
    v_rows INT;
BEGIN
    v_coupon := NULLIF(upper(trim(p_coupon_code)), '');
    IF jsonb_array_length(p_items) = 0 THEN RAISE EXCEPTION 'Cart is empty'; END IF;

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
        v_variant_id := NULLIF((v_item->>'variant_id')::text, '')::uuid;
        v_requested_qty := (v_item->>'quantity')::int;
        IF v_requested_qty IS NULL OR v_requested_qty < 1 THEN RAISE EXCEPTION 'Invalid quantity'; END IF;

        IF v_variant_id IS NOT NULL THEN
            SELECT pv.price, pv.mrp, pv.stock, pv.product_id, p.name, p.image_url,
                   COALESCE(pv.option1_value, '') || COALESCE(' - ' || pv.option2_value, '')
            INTO v_unit_price, v_mrp, v_stock, v_product_id, v_product_name, v_product_image, v_variant_label
            FROM public.product_variants pv JOIN public.products p ON p.id = pv.product_id
            WHERE pv.id = v_variant_id AND pv.is_active = true AND p.is_active = true FOR UPDATE OF pv;
            IF NOT FOUND THEN RAISE EXCEPTION 'Variant not found or inactive: %', v_variant_id; END IF;
            IF v_stock < v_requested_qty THEN RAISE EXCEPTION 'Insufficient stock for variant % (only % available)', v_variant_id, v_stock; END IF;
            IF v_unit_price IS NULL THEN RAISE EXCEPTION 'Variant price missing'; END IF;
        ELSE
            v_product_id := (v_item->>'product_id')::uuid;
            IF v_product_id IS NULL THEN RAISE EXCEPTION 'Product id missing'; END IF;
            SELECT p.price, p.mrp, p.stock, p.id, p.name, p.image_url
            INTO v_unit_price, v_mrp, v_stock, v_product_id, v_product_name, v_product_image
            FROM public.products p WHERE p.id = v_product_id AND p.is_active = true FOR UPDATE OF p;
            IF NOT FOUND THEN RAISE EXCEPTION 'Product not found or inactive: %', v_product_id; END IF;
            IF v_stock < v_requested_qty THEN RAISE EXCEPTION 'Insufficient stock for product % (only % available)', v_product_id, v_stock; END IF;
            v_variant_label := NULL;
        END IF;
        v_subtotal := v_subtotal + (v_unit_price * v_requested_qty);
    END LOOP;

    v_shipping := public.calculate_shipping(v_subtotal);

    IF v_coupon IS NOT NULL THEN
      SELECT discount, error, coupon_id INTO v_coupon_discount, v_coupon_err, v_coupon_id FROM public.validate_coupon(v_coupon, p_user_id, v_subtotal);
      IF v_coupon_err IS NOT NULL THEN RAISE EXCEPTION '%', v_coupon_err; END IF;
      v_discount := COALESCE(v_coupon_discount, 0);
      UPDATE public.coupons SET used_count = used_count + 1, updated_at = now() WHERE id = v_coupon_id AND (max_uses IS NULL OR used_count < max_uses);
      IF NOT FOUND THEN RAISE EXCEPTION 'Coupon just reached usage limit'; END IF;
    END IF;

    v_total := v_subtotal + v_shipping - v_discount;
    IF v_total < 0 THEN v_total := 0; END IF;

    INSERT INTO public.orders (user_id, subtotal, shipping, discount_amount, total, currency, shipping_address, shipping_address_snapshot, payment_method, payment_status, fulfillment_status, status, customer_email, coupon_code, notes)
    VALUES (p_user_id, v_subtotal, v_shipping, v_discount, v_total, 'INR', p_shipping_address, p_shipping_address, p_payment_method, 'pending'::public.payment_status, 'pending'::public.fulfillment_status, 'pending'::public.order_status, p_customer_email, v_coupon, NULL)
    RETURNING id INTO v_order_id;

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
        v_variant_id := NULLIF((v_item->>'variant_id')::text, '')::uuid;
        v_requested_qty := (v_item->>'quantity')::int;
        IF v_variant_id IS NOT NULL THEN
            SELECT pv.price, pv.mrp, pv.product_id, p.name, p.image_url, COALESCE(pv.option1_value, '') || COALESCE(' - ' || pv.option2_value, '')
            INTO v_unit_price, v_mrp, v_product_id, v_product_name, v_product_image, v_variant_label
            FROM public.product_variants pv JOIN public.products p ON p.id = pv.product_id WHERE pv.id = v_variant_id;
            UPDATE public.product_variants SET stock = stock - v_requested_qty WHERE id = v_variant_id AND stock >= v_requested_qty;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            IF v_rows = 0 THEN RAISE EXCEPTION 'Concurrent stock update failed for variant %', v_variant_id; END IF;
        ELSE
            v_product_id := (v_item->>'product_id')::uuid;
            SELECT p.price, p.mrp, p.id, p.name, p.image_url INTO v_unit_price, v_mrp, v_product_id, v_product_name, v_product_image FROM public.products p WHERE p.id = v_product_id;
            v_variant_label := NULL;
            UPDATE public.products SET stock = stock - v_requested_qty WHERE id = v_product_id AND stock >= v_requested_qty;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            IF v_rows = 0 THEN RAISE EXCEPTION 'Concurrent stock update failed for product %', v_product_id; END IF;
        END IF;
        INSERT INTO public.order_items (order_id, product_id, variant_id, product_name, product_image, sku, quantity, unit_price, mrp, total)
        VALUES (v_order_id, v_product_id, v_variant_id, v_product_name, v_product_image, NULL, v_requested_qty, v_unit_price, v_mrp, v_unit_price * v_requested_qty);
    END LOOP;

    DELETE FROM public.cart_items WHERE user_id = p_user_id;
    RETURN v_order_id;
END; $$;
GRANT EXECUTE ON FUNCTION public.create_order_with_stock_check(UUID, JSONB, JSONB, TEXT, TEXT, TEXT) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.create_order_with_stock_check(UUID, JSONB, JSONB, TEXT, TEXT, TEXT) FROM PUBLIC;

REVOKE INSERT ON public.orders FROM authenticated;
REVOKE INSERT ON public.order_items FROM authenticated;
REVOKE INSERT ON public.payments FROM authenticated;
REVOKE UPDATE ON public.payments FROM authenticated;

DROP POLICY IF EXISTS "Users create own orders" ON public.orders;
DROP POLICY IF EXISTS "Users insert own order items" ON public.order_items;
DROP POLICY IF EXISTS "Users insert own payments" ON public.payments;

DROP POLICY IF EXISTS "No direct order insert" ON public.orders;
CREATE POLICY "No direct order insert" ON public.orders FOR INSERT TO authenticated WITH CHECK (false);
DROP POLICY IF EXISTS "No direct order_items insert" ON public.order_items;
CREATE POLICY "No direct order_items insert" ON public.order_items FOR INSERT TO authenticated WITH CHECK (false);
DROP POLICY IF EXISTS "No direct payments insert" ON public.payments;
CREATE POLICY "No direct payments insert" ON public.payments FOR INSERT TO authenticated WITH CHECK (false);

-- Migration 19: Fulfillment Hardening
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS shipped_at TIMESTAMPTZ;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS expected_delivery_date DATE;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS forwarding_failure_reason TEXT;

CREATE TABLE IF NOT EXISTS public.order_status_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  previous_status TEXT,
  new_status TEXT,
  previous_fulfillment TEXT,
  new_fulfillment TEXT,
  changed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.order_status_history ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins read history" ON public.order_status_history;
CREATE POLICY "Admins read history" ON public.order_status_history FOR SELECT TO authenticated USING (public.has_role(auth.uid(),'admin'));
DROP POLICY IF EXISTS "Customers read own history" ON public.order_status_history;
CREATE POLICY "Customers read own history" ON public.order_status_history FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_id AND o.user_id = auth.uid()));
GRANT SELECT ON public.order_status_history TO authenticated;
GRANT ALL ON public.order_status_history TO service_role;
CREATE INDEX IF NOT EXISTS idx_order_history_order ON public.order_status_history(order_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.log_order_status_change()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF (OLD.status IS DISTINCT FROM NEW.status) OR (OLD.fulfillment_status IS DISTINCT FROM NEW.fulfillment_status) THEN
    INSERT INTO public.order_status_history (order_id, previous_status, new_status, previous_fulfillment, new_fulfillment, changed_by)
    VALUES (NEW.id, OLD.status::text, NEW.status::text, OLD.fulfillment_status::text, NEW.fulfillment_status::text, auth.uid());
  END IF;
  IF NEW.fulfillment_status = 'shipped' AND OLD.fulfillment_status <> 'shipped' AND NEW.shipped_at IS NULL THEN
    NEW.shipped_at := now();
  END IF;
  IF NEW.fulfillment_status = 'delivered' AND OLD.fulfillment_status <> 'delivered' AND NEW.delivered_at IS NULL THEN
    NEW.delivered_at := now();
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS trg_log_order_status ON public.orders;
CREATE TRIGGER trg_log_order_status BEFORE UPDATE OF status, fulfillment_status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.log_order_status_change();

CREATE TABLE IF NOT EXISTS public.order_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  event TEXT NOT NULL CHECK (event IN ('order_placed','payment_success','order_confirmed','order_shipped','order_delivered','order_cancelled')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  provider TEXT DEFAULT 'none',
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.order_notifications ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins read notifications" ON public.order_notifications;
CREATE POLICY "Admins read notifications" ON public.order_notifications FOR SELECT TO authenticated USING (public.has_role(auth.uid(),'admin'));
DROP POLICY IF EXISTS "Customers read own notifications" ON public.order_notifications;
CREATE POLICY "Customers read own notifications" ON public.order_notifications FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_id AND o.user_id = auth.uid()));
GRANT SELECT ON public.order_notifications TO authenticated;
GRANT ALL ON public.order_notifications TO service_role;
CREATE INDEX IF NOT EXISTS idx_order_notifications_order ON public.order_notifications(order_id, created_at DESC);
CREATE TRIGGER order_notifications_updated BEFORE UPDATE ON public.order_notifications FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE FUNCTION public.enqueue_order_notification()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_event TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_event := 'order_placed';
  ELSIF NEW.payment_status = 'paid' AND OLD.payment_status <> 'paid' THEN
    v_event := 'payment_success';
  ELSIF NEW.status = 'confirmed' AND OLD.status <> 'confirmed' THEN
    v_event := 'order_confirmed';
  ELSIF NEW.fulfillment_status = 'shipped' AND OLD.fulfillment_status <> 'shipped' THEN
    v_event := 'order_shipped';
  ELSIF NEW.fulfillment_status = 'delivered' AND OLD.fulfillment_status <> 'delivered' THEN
    v_event := 'order_delivered';
  ELSIF NEW.status = 'cancelled' AND OLD.status <> 'cancelled' THEN
    v_event := 'order_cancelled';
  ELSE
    RETURN NEW;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.order_notifications WHERE order_id = NEW.id AND event = v_event AND status = 'pending') THEN
    INSERT INTO public.order_notifications (order_id, event, status, provider)
    VALUES (NEW.id, v_event, 'pending', 'none');
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS trg_enqueue_notification_insert ON public.orders;
CREATE TRIGGER trg_enqueue_notification_insert AFTER INSERT ON public.orders FOR EACH ROW EXECUTE FUNCTION public.enqueue_order_notification();
DROP TRIGGER IF EXISTS trg_enqueue_notification_update ON public.orders;
CREATE TRIGGER trg_enqueue_notification_update AFTER UPDATE OF status, payment_status, fulfillment_status ON public.orders FOR EACH ROW EXECUTE FUNCTION public.enqueue_order_notification();

DROP FUNCTION IF EXISTS public.lookup_order(uuid, text);
DROP FUNCTION IF EXISTS public.lookup_order(text, text);

CREATE OR REPLACE FUNCTION public.lookup_order(_order_id UUID, _email TEXT)
RETURNS TABLE (
  id UUID, order_number TEXT, status TEXT, total NUMERIC, created_at TIMESTAMPTZ,
  tracking_carrier TEXT, tracking_number TEXT, tracking_url TEXT,
  forwarding_status TEXT, fulfillment_status TEXT,
  payment_status TEXT, payment_method TEXT, customer_email TEXT,
  shipped_at TIMESTAMPTZ, delivered_at TIMESTAMPTZ, expected_delivery_date DATE
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.id, o.order_number, o.status::TEXT, o.total, o.created_at,
         o.tracking_carrier, o.tracking_number, o.tracking_url,
         o.forwarding_status, o.fulfillment_status::TEXT,
         o.payment_status::TEXT, o.payment_method, o.customer_email,
         o.shipped_at, o.delivered_at, o.expected_delivery_date
  FROM public.orders o
  WHERE o.id = _order_id AND lower(o.customer_email) = lower(_email)
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.lookup_order(_order_number TEXT, _email TEXT)
RETURNS TABLE (
  id UUID, order_number TEXT, status TEXT, total NUMERIC, created_at TIMESTAMPTZ,
  tracking_carrier TEXT, tracking_number TEXT, tracking_url TEXT,
  forwarding_status TEXT, fulfillment_status TEXT,
  payment_status TEXT, payment_method TEXT, customer_email TEXT,
  shipped_at TIMESTAMPTZ, delivered_at TIMESTAMPTZ, expected_delivery_date DATE
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.id, o.order_number, o.status::TEXT, o.total, o.created_at,
         o.tracking_carrier, o.tracking_number, o.tracking_url,
         o.forwarding_status, o.fulfillment_status::TEXT,
         o.payment_status::TEXT, o.payment_method, o.customer_email,
         o.shipped_at, o.delivered_at, o.expected_delivery_date
  FROM public.orders o
  WHERE (upper(o.order_number) = upper(_order_number) OR o.id::text = _order_number) AND lower(o.customer_email) = lower(_email)
  LIMIT 1;
$$;
GRANT EXECUTE ON FUNCTION public.lookup_order(UUID, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lookup_order(TEXT, TEXT) TO anon, authenticated;

