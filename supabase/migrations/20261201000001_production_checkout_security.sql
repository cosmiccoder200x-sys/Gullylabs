
-- Forward-only repair for installations where the feature migration is already recorded.
-- Existing data is not rewritten. Validate historical schema and payment records before rollout.
ALTER TYPE public.payment_status ADD VALUE IF NOT EXISTS 'paid';
ALTER TABLE public.product_variants ADD COLUMN IF NOT EXISTS mrp numeric(10,2);
ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS sku text,
  ADD COLUMN IF NOT EXISTS unit_price numeric(10,2),
  ADD COLUMN IF NOT EXISTS total numeric(10,2);
-- Preserve historical price snapshots; populate only previously missing derived fields.
UPDATE public.order_items SET unit_price=price WHERE unit_price IS NULL;
UPDATE public.order_items SET total=price*quantity WHERE total IS NULL;
-- Fail if preexisting cart rows conflict rather than deleting customer data.
CREATE UNIQUE INDEX IF NOT EXISTS uq_cart_user_product_variant_nulls
  ON public.cart_items (user_id, product_id, variant_id) NULLS NOT DISTINCT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_wishlist_user_product_variant_nulls
  ON public.wishlist_items (user_id, product_id, variant_id) NULLS NOT DISTINCT;

-- Hosted schema preflight found the September feature migration was never applied.
-- The feature DDL below is idempotent and also works after a clean migration replay.
-- =========================================================
-- FEATURE ENHANCEMENTS: Phone Auth, Videos, Returns, Chat, Notifications
-- =========================================================

-- 1. PHONE AUTH: Add phone_verified and phone_otp fields to profiles
ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS phone_verified BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS phone_otp_attempts INT NOT NULL DEFAULT 0;
ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS otp_expires_at TIMESTAMPTZ;

-- 2. PRODUCT VIDEOS: Add videos JSON column to products table
ALTER TABLE public.products
    ADD COLUMN IF NOT EXISTS videos_json JSONB DEFAULT '[]'::jsonb;

-- 3. PRODUCT IMAGES: Add video_url to product_images for per-image videos
ALTER TABLE public.product_images
    ADD COLUMN IF NOT EXISTS video_url TEXT;

-- 4. RETURN REQUESTS: New table for return/refund workflow
CREATE TABLE IF NOT EXISTS public.return_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
    order_item_id UUID REFERENCES public.order_items(id) ON DELETE CASCADE,
    return_type TEXT NOT NULL DEFAULT 'return', -- 'return' | 'refund' | 'exchange'
    reason TEXT NOT NULL,
    description TEXT,
    status TEXT NOT NULL DEFAULT 'pending' -- 'pending' | 'approved' | 'rejected' | 'processed'
    ,
    approved_by UUID REFERENCES public.profiles(id),
    approved_at TIMESTAMPTZ,
    rejection_reason TEXT,
    tracking_number TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.return_requests
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_return_requests_user ON public.return_requests(user_id);
CREATE INDEX IF NOT EXISTS idx_return_requests_order ON public.return_requests(order_id);
CREATE INDEX IF NOT EXISTS idx_return_requests_status ON public.return_requests(status);

-- 5. ORDER NOTIFICATIONS: Enhanced notification system
ALTER TABLE public.order_notifications
    ADD COLUMN IF NOT EXISTS channel TEXT DEFAULT 'email',
    ADD COLUMN IF NOT EXISTS notification_type TEXT DEFAULT 'status_update',
    ADD COLUMN IF NOT EXISTS title TEXT,
    ADD COLUMN IF NOT EXISTS body TEXT;

-- 6. CHAT MESSAGES: New table for customer support chat
CREATE TABLE IF NOT EXISTS public.chat_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
    order_id UUID REFERENCES public.orders(id) ON DELETE CASCADE,
    sender_type TEXT NOT NULL DEFAULT 'customer', -- 'customer' | 'agent'
    message TEXT NOT NULL,
    is_read BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_chat_order ON public.chat_messages(order_id);
CREATE INDEX IF NOT EXISTS idx_chat_user ON public.chat_messages(user_id);
CREATE INDEX IF NOT EXISTS idx_chat_created ON public.chat_messages(created_at DESC);

-- 7. DELIVERY NOTIFICATIONS: New table for push/email notifications
CREATE TABLE IF NOT EXISTS public.delivery_notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
    user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL, -- 'shipped' | 'out_for_delivery' | 'delivered' | 'failed'
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    channel TEXT NOT NULL DEFAULT 'push', -- 'push' | 'email' | 'sms'
    sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    read_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_delivery_notif_order ON public.delivery_notifications(order_id);
CREATE INDEX IF NOT EXISTS idx_delivery_notif_user ON public.delivery_notifications(user_id);

-- 8. REFUND TRANSACTIONS: Track refund status
CREATE TABLE IF NOT EXISTS public.refund_transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    return_request_id UUID REFERENCES public.return_requests(id) ON DELETE CASCADE,
    order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
    amount NUMERIC NOT NULL,
    currency TEXT NOT NULL DEFAULT 'INR',
    method TEXT NOT NULL, -- 'original' | 'wallet' | 'bank_transfer'
    status TEXT NOT NULL DEFAULT 'pending' -- 'pending' | 'processing' | 'completed' | 'failed'
    ,
    reference_number TEXT,
    processed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_refund_order ON public.refund_transactions(order_id);

-- 9. WISHLIST: Add variant_id support and timestamps
CREATE INDEX IF NOT EXISTS idx_wishlist_user_product ON public.wishlist_items(user_id, product_id);

-- 10. ENABLE REALTIME PUBLICATIONS
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'return_requests') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.return_requests;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'chat_messages') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.chat_messages;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'delivery_notifications') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.delivery_notifications;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'orders') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.orders;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'order_notifications') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.order_notifications;
  END IF;
END $$;

-- 11. FUNCTION: Update updated_at for return_requests
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = '';

DROP TRIGGER IF EXISTS return_requests_updated ON public.return_requests;
CREATE TRIGGER return_requests_updated BEFORE UPDATE ON public.return_requests
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.products ADD COLUMN IF NOT EXISTS product_type text CHECK (product_type IN ('physical', 'digital')) DEFAULT 'physical';
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS digital_metadata jsonb DEFAULT '{}'::jsonb;

-- 10. REFERRALS: Add referral_code to profiles and create referrals table
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS referral_code TEXT UNIQUE;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS referred_by UUID REFERENCES public.profiles(id);
CREATE TABLE IF NOT EXISTS public.referrals (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    referrer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    referred_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    reward_claimed BOOLEAN DEFAULT FALSE,
    UNIQUE(referrer_id, referred_user_id)
);
CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON public.referrals(referrer_id);
CREATE INDEX IF NOT EXISTS idx_referrals_referred ON public.referrals(referred_user_id);

-- Explicit grants and RLS for new feature tables, including on existing installations.
ALTER TABLE public.return_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refund_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referrals ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.return_requests, public.chat_messages, public.delivery_notifications,
  public.refund_transactions, public.referrals FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.return_requests, public.chat_messages,
  public.delivery_notifications, public.refund_transactions, public.referrals TO authenticated;
GRANT ALL ON public.return_requests, public.chat_messages, public.delivery_notifications,
  public.refund_transactions, public.referrals TO service_role;

DROP POLICY IF EXISTS "Users can read own return requests" ON public.return_requests;
CREATE POLICY "Users can read own return requests" ON public.return_requests FOR SELECT TO authenticated
  USING (user_id = auth.uid() AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_id AND o.user_id = auth.uid()));
DROP POLICY IF EXISTS "Users can insert own return requests" ON public.return_requests;
CREATE POLICY "Users can insert own return requests" ON public.return_requests FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND status = 'pending' AND approved_by IS NULL AND approved_at IS NULL
    AND rejection_reason IS NULL AND tracking_number IS NULL
    AND return_type IN ('return', 'refund', 'exchange')
    AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_id AND o.user_id = auth.uid())
    AND (order_item_id IS NULL OR EXISTS (
      SELECT 1 FROM public.order_items i WHERE i.id = order_item_id AND i.order_id = return_requests.order_id
    )));

DROP POLICY IF EXISTS "Users can read own chat messages" ON public.chat_messages;
CREATE POLICY "Users can read own chat messages" ON public.chat_messages FOR SELECT TO authenticated
  USING (user_id = auth.uid() AND (order_id IS NULL OR EXISTS (
    SELECT 1 FROM public.orders o WHERE o.id = order_id AND o.user_id = auth.uid()
  )));
DROP POLICY IF EXISTS "Users can insert own chat messages" ON public.chat_messages;
CREATE POLICY "Users can insert own chat messages" ON public.chat_messages FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND sender_type = 'customer' AND NOT is_read
    AND (order_id IS NULL OR EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_id AND o.user_id = auth.uid())));

DROP POLICY IF EXISTS "Users can read own delivery notifications" ON public.delivery_notifications;
CREATE POLICY "Users can read own delivery notifications" ON public.delivery_notifications FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_id AND o.user_id = auth.uid())
    AND (user_id IS NULL OR user_id = auth.uid()));

DROP POLICY IF EXISTS "Users can read own refund transactions" ON public.refund_transactions;
CREATE POLICY "Users can read own refund transactions" ON public.refund_transactions FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_id AND o.user_id = auth.uid()));

DROP POLICY IF EXISTS "Users can view own referrals" ON public.referrals;
CREATE POLICY "Users can view own referrals" ON public.referrals FOR SELECT TO authenticated
  USING (auth.uid() IN (referrer_id, referred_user_id));
-- Referrals and rewards must be attributed by a trusted backend/admin, not arbitrary customers.
DROP POLICY IF EXISTS "Users can insert own referrals" ON public.referrals;
DROP POLICY IF EXISTS "Admins can manage return requests" ON public.return_requests;
CREATE POLICY "Admins can manage return requests" ON public.return_requests FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin')) WITH CHECK (public.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "Admins can manage chat messages" ON public.chat_messages;
CREATE POLICY "Admins can manage chat messages" ON public.chat_messages FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin')) WITH CHECK (public.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "Admins can view delivery notifications" ON public.delivery_notifications;
CREATE POLICY "Admins can view delivery notifications" ON public.delivery_notifications FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin')) WITH CHECK (public.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "Admins can manage refund transactions" ON public.refund_transactions;
CREATE POLICY "Admins can manage refund transactions" ON public.refund_transactions FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin')) WITH CHECK (public.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "Admins can manage all referrals" ON public.referrals;
CREATE POLICY "Admins can manage all referrals" ON public.referrals FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin')) WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE OR REPLACE FUNCTION public.validate_cart(p_user_id UUID)
RETURNS TABLE (
    product_id UUID,
    variant_id UUID,
    name TEXT,
    image_url TEXT,
    quantity INT,
    available_stock INT,
    unit_price NUMERIC(10,2),
    mrp NUMERIC(10,2),
    is_valid BOOLEAN,
    error_message TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_item RECORD;
    v_stock INT;
    v_price NUMERIC(10,2);
    v_mrp NUMERIC(10,2);
    v_name TEXT;
    v_image TEXT;
    v_is_valid BOOLEAN;
    v_error TEXT;
BEGIN
    IF auth.uid() IS NULL OR p_user_id IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'Cart access denied' USING ERRCODE = '42501';
    END IF;
    FOR v_item IN
        SELECT ci.product_id, ci.variant_id, ci.quantity
        FROM public.cart_items ci
        WHERE ci.user_id = auth.uid()
    LOOP
        v_is_valid := true;
        v_error := NULL;

        IF v_item.variant_id IS NOT NULL THEN
            SELECT pv.stock, pv.price, pv.mrp, p.name, p.image_url
            INTO v_stock, v_price, v_mrp, v_name, v_image
            FROM public.product_variants pv
            JOIN public.products p ON p.id = pv.product_id
            WHERE pv.id = v_item.variant_id AND pv.product_id = v_item.product_id AND pv.currency = 'INR' AND p.currency = 'INR' AND pv.is_active = true AND p.is_active = true;

            IF NOT FOUND THEN
                v_is_valid := false;
                v_error := 'Variant no longer available';
                v_stock := 0;
                v_price := 0;
                v_mrp := NULL;
                v_name := 'Unknown';
                v_image := NULL;
            ELSIF v_price IS NULL OR v_price < 0 OR v_item.quantity < 1 OR v_stock < v_item.quantity THEN
                v_is_valid := false;
                v_error := 'Insufficient stock (only ' || v_stock || ' available)';
            END IF;
        ELSE
            SELECT p.stock, p.price, p.mrp, p.name, p.image_url
            INTO v_stock, v_price, v_mrp, v_name, v_image
            FROM public.products p
            WHERE p.id = v_item.product_id AND p.currency = 'INR' AND p.is_active = true;

            IF NOT FOUND THEN
                v_is_valid := false;
                v_error := 'Product no longer available';
                v_stock := 0;
                v_price := 0;
                v_mrp := NULL;
                v_name := 'Unknown';
                v_image := NULL;
            ELSIF v_price IS NULL OR v_price < 0 OR v_item.quantity < 1 OR v_stock < v_item.quantity THEN
                v_is_valid := false;
                v_error := 'Insufficient stock (only ' || v_stock || ' available)';
            END IF;
        END IF;

        RETURN QUERY SELECT v_item.product_id, v_item.variant_id, v_name, v_image,
            v_item.quantity, v_stock, v_price, v_mrp, v_is_valid, v_error;
    END LOOP;
END;
$$;


CREATE OR REPLACE FUNCTION public.validate_coupon(p_code TEXT, p_user_id UUID, p_subtotal NUMERIC)
RETURNS TABLE (discount NUMERIC, error TEXT, coupon_id UUID, coupon_code TEXT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_coupon RECORD; v_discount NUMERIC := 0; v_err TEXT := NULL; v_user_count INT := 0;
BEGIN
  IF auth.uid() IS NULL OR p_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Coupon access denied' USING ERRCODE = '42501';
  END IF;
  IF p_subtotal IS NULL OR p_subtotal < 0 THEN
    RAISE EXCEPTION 'Invalid subtotal';
  END IF;
  IF p_code IS NULL OR trim(p_code) = '' THEN RETURN QUERY SELECT 0::NUMERIC, 'No coupon'::TEXT, NULL::UUID, NULL::TEXT; RETURN; END IF;
  SELECT * INTO v_coupon FROM public.coupons WHERE code = upper(trim(p_code)) LIMIT 1;
  IF NOT FOUND THEN RETURN QUERY SELECT 0::NUMERIC, 'Invalid coupon'::TEXT, NULL::UUID, upper(trim(p_code))::TEXT; RETURN; END IF;
  IF NOT v_coupon.is_active THEN RETURN QUERY SELECT 0::NUMERIC, 'Coupon disabled'::TEXT, v_coupon.id, v_coupon.code; RETURN; END IF;
  IF v_coupon.starts_at IS NOT NULL AND now() < v_coupon.starts_at THEN RETURN QUERY SELECT 0::NUMERIC, 'Coupon not yet active'::TEXT, v_coupon.id, v_coupon.code; RETURN; END IF;
  IF v_coupon.expires_at IS NOT NULL AND now() > v_coupon.expires_at THEN RETURN QUERY SELECT 0::NUMERIC, 'Coupon expired'::TEXT, v_coupon.id, v_coupon.code; RETURN; END IF;
  IF v_coupon.max_uses IS NOT NULL AND v_coupon.used_count >= v_coupon.max_uses THEN RETURN QUERY SELECT 0::NUMERIC, 'Coupon usage limit reached'::TEXT, v_coupon.id, v_coupon.code; RETURN; END IF;
  IF p_user_id IS NOT NULL AND v_coupon.per_user_limit IS NOT NULL THEN
    SELECT COUNT(*)::int INTO v_user_count FROM public.orders o WHERE o.coupon_code = v_coupon.code AND o.user_id = auth.uid() AND o.status <> 'cancelled';
    IF v_user_count >= v_coupon.per_user_limit THEN RETURN QUERY SELECT 0::NUMERIC, 'You have already used this coupon'::TEXT, v_coupon.id, v_coupon.code; RETURN; END IF;
  END IF;
  IF v_coupon.min_order_total IS NOT NULL AND COALESCE(p_subtotal,0) < v_coupon.min_order_total THEN RETURN QUERY SELECT 0::NUMERIC, format('Minimum order %s required', v_coupon.min_order_total)::TEXT, v_coupon.id, v_coupon.code; RETURN; END IF;
  -- Calculate discount
  IF v_coupon.discount_type = 'percent' THEN
    v_discount := round(COALESCE(p_subtotal,0) * v_coupon.discount_value / 100, 2);
    IF v_coupon.maximum_discount IS NOT NULL AND v_discount > v_coupon.maximum_discount THEN v_discount := v_coupon.maximum_discount; END IF;
  ELSE
    v_discount := LEAST(v_coupon.discount_value, COALESCE(p_subtotal,0));
  END IF;
  IF v_discount < 0 THEN v_discount := 0; END IF;
  RETURN QUERY SELECT v_discount, NULL::TEXT, v_coupon.id, v_coupon.code;
END; $$;

CREATE OR REPLACE FUNCTION public.create_order_with_stock_check(
    p_user_id UUID, p_items JSONB, p_shipping_address JSONB,
    p_payment_method TEXT DEFAULT 'cod', p_coupon_code TEXT DEFAULT NULL,
    p_customer_email TEXT DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    v_uid uuid := auth.uid();
    v_order_id uuid;
    v_email text;
    v_cart jsonb;
    v_client jsonb;
    v_lines jsonb := '[]'::jsonb;
    v_ids uuid[];
    v_item record;
    v_price numeric(10,2);
    v_mrp numeric(10,2);
    v_stock integer;
    v_name text;
    v_image text;
    v_sku text;
    v_label text;
    v_subtotal numeric(10,2) := 0;
    v_shipping numeric(10,2);
    v_discount numeric(10,2) := 0;
    v_total numeric(10,2);
    v_coupon text := NULLIF(upper(trim(p_coupon_code)), '');
    v_coupon_id uuid;
    v_coupon_error text;
BEGIN
    IF v_uid IS NULL OR p_user_id IS DISTINCT FROM v_uid THEN
        RAISE EXCEPTION 'Order access denied' USING ERRCODE = '42501';
    END IF;
    IF p_payment_method IS NULL OR p_payment_method NOT IN ('cod','online') THEN
        RAISE EXCEPTION 'Invalid payment method';
    END IF;
    IF jsonb_typeof(p_shipping_address) IS DISTINCT FROM 'object' OR
       jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Invalid checkout request';
    END IF;
    IF length(trim(coalesce(p_shipping_address->>'full_name',''))) NOT BETWEEN 2 AND 80
      OR coalesce(p_shipping_address->>'phone','') !~ '^[0-9]{10,15}$'
      OR length(trim(coalesce(p_shipping_address->>'line1',''))) NOT BETWEEN 3 AND 200
      OR length(coalesce(p_shipping_address->>'line2','')) > 200
      OR length(trim(coalesce(p_shipping_address->>'city',''))) NOT BETWEEN 2 AND 80
      OR length(trim(coalesce(p_shipping_address->>'state',''))) NOT BETWEEN 2 AND 80
      OR coalesce(p_shipping_address->>'pincode','') !~ '^[0-9]{6}$' THEN
      RAISE EXCEPTION 'Invalid shipping address';
    END IF;
    SELECT email INTO v_email FROM auth.users WHERE id = v_uid;
    -- Serialize concurrent checkouts for the same customer; lock existing cart rows.
    PERFORM pg_advisory_xact_lock(hashtextextended(v_uid::text, 0));
    SELECT array_agg(c.id), jsonb_agg(jsonb_build_object('product_id', c.product_id,
        'variant_id', c.variant_id, 'quantity', c.quantity) ORDER BY c.product_id, c.variant_id NULLS FIRST)
      INTO v_ids, v_cart
      FROM (SELECT id, product_id, variant_id, quantity FROM public.cart_items
            WHERE user_id = v_uid ORDER BY product_id, variant_id NULLS FIRST FOR UPDATE) c;
    IF v_cart IS NULL THEN RAISE EXCEPTION 'Cart is empty'; END IF;
    SELECT jsonb_agg(jsonb_build_object('product_id', x.product_id, 'variant_id', x.variant_id,
        'quantity', x.quantity) ORDER BY x.product_id, x.variant_id NULLS FIRST)
      INTO v_client FROM jsonb_to_recordset(p_items) AS x(product_id uuid, variant_id uuid, quantity int);
    IF v_client IS DISTINCT FROM v_cart THEN RAISE EXCEPTION 'Cart changed; refresh checkout'; END IF;

    -- Lock catalog rows and reserve stock in the same transaction as order creation.
    FOR v_item IN SELECT * FROM jsonb_to_recordset(v_cart)
      AS x(product_id uuid, variant_id uuid, quantity int) ORDER BY product_id,variant_id NULLS FIRST
    LOOP
        IF v_item.quantity IS NULL OR v_item.quantity < 1 THEN RAISE EXCEPTION 'Invalid quantity'; END IF;
        IF v_item.variant_id IS NOT NULL THEN
            SELECT pv.price, pv.mrp, pv.stock, p.name, COALESCE(pv.image_url,p.image_url), pv.sku,
                concat_ws(' - ', pv.option1_value,pv.option2_value)
            INTO v_price,v_mrp,v_stock,v_name,v_image,v_sku,v_label
            FROM public.product_variants pv JOIN public.products p ON p.id=pv.product_id
            WHERE pv.id=v_item.variant_id AND p.id=v_item.product_id AND pv.is_active AND p.is_active
              AND pv.currency='INR' AND p.currency='INR' FOR UPDATE OF p,pv;
            IF NOT FOUND THEN RAISE EXCEPTION 'Variant unavailable or does not belong to product'; END IF;
        ELSE
            SELECT price,mrp,stock,name,image_url,sku,NULL::text
              INTO v_price,v_mrp,v_stock,v_name,v_image,v_sku,v_label
              FROM public.products WHERE id=v_item.product_id AND is_active AND currency='INR' FOR UPDATE;
            IF NOT FOUND THEN RAISE EXCEPTION 'Product unavailable'; END IF;
        END IF;
        IF v_price IS NULL OR v_price < 0 OR v_stock < v_item.quantity THEN
            RAISE EXCEPTION 'Invalid price or insufficient stock';
        END IF;
        IF v_item.variant_id IS NULL THEN
            UPDATE public.products SET stock=stock-v_item.quantity
              WHERE id=v_item.product_id AND stock>=v_item.quantity;
        ELSE
            UPDATE public.product_variants SET stock=stock-v_item.quantity
              WHERE id=v_item.variant_id AND stock>=v_item.quantity;
        END IF;
        IF NOT FOUND THEN RAISE EXCEPTION 'Stock changed'; END IF;
        v_subtotal := v_subtotal + v_price*v_item.quantity;
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'product_id',v_item.product_id,'variant_id',v_item.variant_id,'quantity',v_item.quantity,
          'name',v_name,'image',v_image,'sku',v_sku,'label',v_label,'price',v_price,'mrp',v_mrp));
    END LOOP;
    v_shipping := public.calculate_shipping(v_subtotal);
    IF v_coupon IS NOT NULL THEN
        -- Serializes global and per-customer limits before checking usage.
        PERFORM 1 FROM public.coupons WHERE code=v_coupon FOR UPDATE;
        SELECT discount,error,coupon_id INTO v_discount,v_coupon_error,v_coupon_id
          FROM public.validate_coupon(v_coupon,v_uid,v_subtotal);
        IF v_coupon_error IS NOT NULL OR v_coupon_id IS NULL THEN
            RAISE EXCEPTION '%',COALESCE(v_coupon_error,'Invalid coupon');
        END IF;
        v_discount := LEAST(v_subtotal, GREATEST(0,COALESCE(v_discount,0)));
        UPDATE public.coupons SET used_count=used_count+1 WHERE id=v_coupon_id;
    END IF;
    v_total := v_subtotal+v_shipping-v_discount;
    IF p_payment_method='online' AND v_total <= 0 THEN RAISE EXCEPTION 'Online payment requires a positive total'; END IF;
    INSERT INTO public.orders(user_id,subtotal,shipping,discount_amount,total,currency,
      shipping_address,shipping_address_snapshot,payment_method,payment_status,fulfillment_status,status,customer_email,coupon_code)
    VALUES(v_uid,v_subtotal,v_shipping,v_discount,v_total,'INR',p_shipping_address,p_shipping_address,
      p_payment_method,'pending','pending','pending',v_email,v_coupon) RETURNING id INTO v_order_id;
    INSERT INTO public.order_items(order_id,product_id,variant_id,quantity,product_name,product_image,sku,variant_label,price,unit_price,mrp,total)
    SELECT v_order_id,x.product_id,x.variant_id,x.quantity,x.name,x.image,x.sku,x.label,x.price,x.price,x.mrp,x.price*x.quantity
      FROM jsonb_to_recordset(v_lines) AS x(product_id uuid,variant_id uuid,quantity int,name text,image text,sku text,label text,price numeric,mrp numeric);
    DELETE FROM public.cart_items WHERE user_id=v_uid AND id=ANY(v_ids);
    RETURN v_order_id;
END $$;

REVOKE EXECUTE ON FUNCTION public.create_order_with_stock_check(uuid,jsonb,jsonb,text,text,text),
  public.validate_cart(uuid), public.validate_coupon(text,uuid,numeric)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_order_with_stock_check(uuid,jsonb,jsonb,text,text,text),
  public.validate_cart(uuid), public.validate_coupon(text,uuid,numeric) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.decrement_product_stock(uuid,int), public.decrement_variant_stock(uuid,int)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.decrement_product_stock(uuid,int), public.decrement_variant_stock(uuid,int) TO service_role;

-- Prevent browser updates to authoritative online payment/order data, including by admin sessions.
CREATE OR REPLACE FUNCTION public.protect_online_order_payment()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user IN ('authenticated','anon') AND
      (NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.total IS DISTINCT FROM OLD.total OR
       NEW.subtotal IS DISTINCT FROM OLD.subtotal OR NEW.shipping IS DISTINCT FROM OLD.shipping OR
       NEW.discount_amount IS DISTINCT FROM OLD.discount_amount OR NEW.currency IS DISTINCT FROM OLD.currency OR
       NEW.payment_method IS DISTINCT FROM OLD.payment_method OR
       (OLD.payment_method='online' AND NEW.payment_status IS DISTINCT FROM OLD.payment_status)) THEN
    RAISE EXCEPTION 'Authoritative order fields cannot be changed from a browser' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_protect_online_order_payment ON public.orders;
CREATE TRIGGER trg_protect_online_order_payment BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.protect_online_order_payment();
REVOKE INSERT,UPDATE,DELETE ON public.payments FROM PUBLIC,anon,authenticated;
REVOKE INSERT,DELETE ON public.orders FROM PUBLIC,anon,authenticated;
REVOKE INSERT,UPDATE,DELETE ON public.order_items FROM PUBLIC,anon,authenticated;

-- Hosted preflight: views must respect caller RLS, and inventory view is staff-only.
ALTER VIEW public.category_product_counts SET (security_invoker = true);
CREATE OR REPLACE VIEW public.low_stock_products WITH (security_invoker = true) AS
SELECT id, name, slug, stock, sku, supplier_id FROM public.products
WHERE is_active = true AND stock <= 5
  AND (current_user = 'service_role' OR public.has_role(auth.uid(), 'admin'))
ORDER BY stock ASC;
REVOKE ALL ON public.low_stock_products FROM PUBLIC, anon;
GRANT SELECT ON public.low_stock_products TO authenticated, service_role;

-- Customers may only set the read timestamp of a notification for their own order.
REVOKE UPDATE ON public.delivery_notifications FROM PUBLIC, anon, authenticated;
GRANT UPDATE (read_at) ON public.delivery_notifications TO authenticated;
DROP POLICY IF EXISTS "Users can mark own delivery notifications read" ON public.delivery_notifications;
CREATE POLICY "Users can mark own delivery notifications read"
  ON public.delivery_notifications FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_id AND o.user_id = auth.uid())
    AND (user_id IS NULL OR user_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_id AND o.user_id = auth.uid())
    AND (user_id IS NULL OR user_id = auth.uid()) AND read_at IS NOT NULL);

-- Trigger-only functions do not need direct public RPC access.
REVOKE EXECUTE ON FUNCTION public.enqueue_order_notification(), public.log_order_status_change(),
  public.prevent_verified_tamper(), public.refresh_product_rating(), public.set_verified_purchase()
  FROM PUBLIC, anon, authenticated;
