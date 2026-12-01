-- Disposable rehearsal fixture derived from recorded hosted DDL, not a production migration.
-- EXTENSIONS
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ENUMS
CREATE TYPE public.payment_status AS ENUM (
    'pending',
    'authorized',
    'captured',
    'failed',
    'refunded',
    'cancelled'
);

CREATE TYPE public.fulfillment_status AS ENUM (
    'pending',
    'processing',
    'packed',
    'shipped',
    'out_for_delivery',
    'delivered',
    'returned',
    'cancelled'
);

CREATE TYPE public.payment_provider AS ENUM (
    'razorpay',
    'cod',
    'manual'
);

-- PROFILES
ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS avatar_url TEXT;

-- CATEGORIES
ALTER TABLE public.categories
    ADD COLUMN IF NOT EXISTS description TEXT,
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

UPDATE public.categories SET is_active = true WHERE is_active IS NULL;

CREATE TRIGGER categories_updated BEFORE UPDATE ON public.categories
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE INDEX IF NOT EXISTS idx_categories_active ON public.categories(is_active) WHERE is_active;

-- PRODUCTS
ALTER TABLE public.products
    ADD COLUMN IF NOT EXISTS sku TEXT UNIQUE,
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'INR',
    ADD COLUMN IF NOT EXISTS weight_grams INT,
    ADD COLUMN IF NOT EXISTS dimensions JSONB DEFAULT '{}'::jsonb;

ALTER TABLE public.products
    DROP CONSTRAINT IF EXISTS products_mrp_check;

ALTER TABLE public.products
    ADD CONSTRAINT products_mrp_check CHECK (mrp IS NULL OR mrp >= price);

UPDATE public.products SET is_active = true WHERE is_active IS NULL;

CREATE INDEX IF NOT EXISTS idx_products_active ON public.products(is_active) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_products_active_category ON public.products(category_id) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_products_slug ON public.products(slug);

-- PRODUCT IMAGES
CREATE TABLE public.product_images (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
    image_url TEXT NOT NULL,
    alt_text TEXT,
    sort_order INT NOT NULL DEFAULT 0,
    is_primary BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT ON public.product_images TO anon, authenticated;
GRANT ALL ON public.product_images TO service_role;
ALTER TABLE public.product_images ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Public read product images"
    ON public.product_images FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY "Admins manage product images"
    ON public.product_images FOR ALL TO authenticated
    USING (public.has_role(auth.uid(), 'admin'))
    WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE INDEX IF NOT EXISTS idx_product_images_product ON public.product_images(product_id);
CREATE INDEX IF NOT EXISTS idx_product_images_primary ON public.product_images(product_id, is_primary) WHERE is_primary;

-- PRODUCT VARIANTS
ALTER TABLE public.product_variants
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS attributes JSONB DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'INR';

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_variants_sku
    ON public.product_variants(sku)
    WHERE sku IS NOT NULL;

UPDATE public.product_variants SET is_active = true WHERE is_active IS NULL;

CREATE INDEX IF NOT EXISTS idx_product_variants_active ON public.product_variants(product_id, is_active) WHERE is_active;

-- ADDRESSES
ALTER TABLE public.addresses
    ADD COLUMN IF NOT EXISTS landmark TEXT,
    ADD COLUMN IF NOT EXISTS country TEXT NOT NULL DEFAULT 'India',
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS uq_addresses_default_per_user
    ON public.addresses(user_id)
    WHERE is_default = true;

CREATE TRIGGER addresses_updated BEFORE UPDATE ON public.addresses
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ORDERS
ALTER TABLE public.orders
    ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'INR',
    ADD COLUMN IF NOT EXISTS fulfillment_status public.fulfillment_status NOT NULL DEFAULT 'pending',
    ADD COLUMN IF NOT EXISTS payment_status public.payment_status NOT NULL DEFAULT 'pending',
    ADD COLUMN IF NOT EXISTS coupon_code TEXT,
    ADD COLUMN IF NOT EXISTS shipping_address_snapshot JSONB;

CREATE INDEX IF NOT EXISTS idx_orders_user_status ON public.orders(user_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_order_number ON public.orders(order_number);
CREATE INDEX IF NOT EXISTS idx_orders_payment_status ON public.orders(payment_status);
CREATE INDEX IF NOT EXISTS idx_orders_fulfillment_status ON public.orders(fulfillment_status);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON public.orders(created_at DESC);

-- ORDER ITEMS
ALTER TABLE public.order_items
    ADD COLUMN IF NOT EXISTS mrp NUMERIC(10,2);

-- PAYMENTS
CREATE TABLE public.payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
    provider public.payment_provider NOT NULL,
    provider_order_id TEXT,
    provider_payment_id TEXT,
    provider_signature TEXT,
    amount NUMERIC(10,2) NOT NULL CHECK (amount >= 0),
    currency TEXT NOT NULL DEFAULT 'INR',
    status public.payment_status NOT NULL DEFAULT 'pending',
    method TEXT,
    metadata JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON public.payments TO authenticated;
GRANT ALL ON public.payments TO service_role;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users view own payments"
    ON public.payments FOR SELECT TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.orders o
            WHERE o.id = payments.order_id
            AND (o.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))
        )
    );

CREATE POLICY "Users insert own payments"
    ON public.payments FOR INSERT TO authenticated
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.orders o
            WHERE o.id = payments.order_id
            AND o.user_id = auth.uid()
        )
    );

CREATE POLICY "Admins manage payments"
    ON public.payments FOR ALL TO authenticated
    USING (public.has_role(auth.uid(), 'admin'))
    WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE TRIGGER payments_updated BEFORE UPDATE ON public.payments
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE INDEX IF NOT EXISTS idx_payments_order ON public.payments(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_provider_order ON public.payments(provider_order_id);
CREATE INDEX IF NOT EXISTS idx_payments_status ON public.payments(status);

-- COUPONS
ALTER TABLE public.coupons
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE TRIGGER coupons_updated BEFORE UPDATE ON public.coupons
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- VALIDATE CART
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
SET search_path = public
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
    FOR v_item IN
        SELECT ci.product_id, ci.variant_id, ci.quantity
        FROM public.cart_items ci
        WHERE ci.user_id = p_user_id
    LOOP
        v_is_valid := true;
        v_error := NULL;

        IF v_item.variant_id IS NOT NULL THEN
            SELECT pv.stock, pv.price, pv.mrp, p.name, p.image_url
            INTO v_stock, v_price, v_mrp, v_name, v_image
            FROM public.product_variants pv
            JOIN public.products p ON p.id = pv.product_id
            WHERE pv.id = v_item.variant_id AND pv.is_active = true AND p.is_active = true;

            IF NOT FOUND THEN
                v_is_valid := false;
                v_error := 'Variant no longer available';
                v_stock := 0;
                v_price := 0;
                v_mrp := NULL;
                v_name := 'Unknown';
                v_image := NULL;
            ELSIF v_stock < v_item.quantity THEN
                v_is_valid := false;
                v_error := 'Insufficient stock (only ' || v_stock || ' available)';
            END IF;
        ELSE
            SELECT p.stock, p.price, p.mrp, p.name, p.image_url
            INTO v_stock, v_price, v_mrp, v_name, v_image
            FROM public.products p
            WHERE p.id = v_item.product_id AND p.is_active = true;

            IF NOT FOUND THEN
                v_is_valid := false;
                v_error := 'Product no longer available';
                v_stock := 0;
                v_price := 0;
                v_mrp := NULL;
                v_name := 'Unknown';
                v_image := NULL;
            ELSIF v_stock < v_item.quantity THEN
                v_is_valid := false;
                v_error := 'Insufficient stock (only ' || v_stock || ' available)';
            END IF;
        END IF;

        RETURN QUERY SELECT v_item.product_id, v_item.variant_id, v_name, v_image,
            v_item.quantity, v_stock, v_price, v_mrp, v_is_valid, v_error;
    END LOOP;
END;
$$;

GRANT EXECUTE ON FUNCTION public.validate_cart(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.decrement_product_stock(p_product_id UUID, p_quantity INT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    UPDATE public.products
    SET stock = stock - p_quantity
    WHERE id = p_product_id
    AND stock >= p_quantity
    AND is_active = true;

    IF FOUND THEN
        RETURN TRUE;
    ELSE
        RETURN FALSE;
    END IF;
END;
$$;

GRANT EXECUTE ON FUNCTION public.decrement_product_stock(uuid, int) TO service_role;

CREATE OR REPLACE FUNCTION public.decrement_variant_stock(p_variant_id UUID, p_quantity INT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    UPDATE public.product_variants
    SET stock = stock - p_quantity
    WHERE id = p_variant_id
    AND stock >= p_quantity
    AND is_active = true;

    IF FOUND THEN
        RETURN TRUE;
    ELSE
        RETURN FALSE;
    END IF;
END;
$$;

GRANT EXECUTE ON FUNCTION public.decrement_variant_stock(uuid, int) TO service_role;

-- Additional Indexes
CREATE INDEX IF NOT EXISTS idx_addresses_user_id ON public.addresses(user_id);
CREATE INDEX IF NOT EXISTS idx_addresses_pincode ON public.addresses(pincode);
CREATE INDEX IF NOT EXISTS idx_cart_items_user_id ON public.cart_items(user_id);
CREATE INDEX IF NOT EXISTS idx_cart_items_product_id ON public.cart_items(product_id);
CREATE INDEX IF NOT EXISTS idx_wishlist_user_id ON public.wishlist_items(user_id);
CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON public.order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_product_id ON public.order_items(product_id);
CREATE INDEX IF NOT EXISTS idx_products_name_search ON public.products USING gin(to_tsvector('english', name));

