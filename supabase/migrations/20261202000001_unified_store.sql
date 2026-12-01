-- Additive unified-store migration; preserve existing physical records.
CREATE TABLE public.digital_store_config (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  mode text NOT NULL DEFAULT 'test' CHECK (mode IN ('test','live')),
  selling_mode text NOT NULL DEFAULT 'physical' CHECK (selling_mode IN ('physical','digital','hybrid'))
);
INSERT INTO public.digital_store_config(id,mode) VALUES(true,'test');
CREATE TABLE public.digital_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
  description text NOT NULL DEFAULT '',
  category text NOT NULL CHECK (category IN ('Templates','Learning','Productivity','Prompt packs','Other')),
  price_paise integer NOT NULL CHECK (price_paise BETWEEN 100 AND 100000000),
  cover_url text CHECK (cover_url IS NULL OR cover_url ~ '^https://'),
  license text NOT NULL DEFAULT 'Personal use',
  published boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.digital_assets (
  product_id uuid PRIMARY KEY REFERENCES public.digital_products(id) ON DELETE RESTRICT,
  object_path text NOT NULL UNIQUE CHECK (object_path LIKE product_id::text || '/%'),
  filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 200)
);
CREATE TABLE public.digital_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES public.digital_products(id) ON DELETE RESTRICT,
  title text NOT NULL,
  amount_paise integer NOT NULL CHECK (amount_paise > 0),
  mode text NOT NULL CHECK (mode IN ('test','live')),
  object_path text NOT NULL,
  filename text NOT NULL,
  provider_order_id text UNIQUE,
  provider_payment_id text UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','failed','paid','refunded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  UNIQUE(user_id,product_id,mode),
  CHECK (status <> 'paid' OR (provider_order_id IS NOT NULL AND provider_payment_id IS NOT NULL AND paid_at IS NOT NULL))
);
ALTER TABLE public.digital_store_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.digital_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.digital_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.digital_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.digital_store_config, public.digital_products, public.digital_assets, public.digital_orders FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.digital_store_config,public.digital_products TO anon,authenticated;
GRANT INSERT,UPDATE ON public.digital_products TO authenticated;
GRANT SELECT,INSERT,UPDATE ON public.digital_assets TO authenticated;
GRANT SELECT ON public.digital_orders TO authenticated;
GRANT ALL ON public.digital_store_config,public.digital_products,public.digital_assets,public.digital_orders TO service_role;
CREATE POLICY digital_mode_read ON public.digital_store_config FOR SELECT TO anon,authenticated USING (true);
CREATE POLICY digital_catalog_read ON public.digital_products FOR SELECT TO anon,authenticated
  USING (published AND EXISTS (SELECT 1 FROM public.digital_store_config WHERE id AND selling_mode IN ('digital','hybrid')));
CREATE POLICY digital_catalog_admin_read ON public.digital_products FOR SELECT TO authenticated
  USING (public.has_role((SELECT auth.uid()),'admin'));
CREATE POLICY digital_catalog_admin_insert ON public.digital_products FOR INSERT TO authenticated
  WITH CHECK (public.has_role((SELECT auth.uid()),'admin'));
CREATE POLICY digital_catalog_admin_update ON public.digital_products FOR UPDATE TO authenticated
  USING (public.has_role((SELECT auth.uid()),'admin'))
  WITH CHECK (public.has_role((SELECT auth.uid()),'admin'));
CREATE POLICY digital_asset_admin ON public.digital_assets FOR ALL TO authenticated
  USING (public.has_role((SELECT auth.uid()),'admin'))
  WITH CHECK (public.has_role((SELECT auth.uid()),'admin'));
CREATE POLICY digital_order_read ON public.digital_orders FOR SELECT TO authenticated
  USING (user_id=(SELECT auth.uid()) OR public.has_role((SELECT auth.uid()),'admin'));

INSERT INTO storage.buckets(id,name,public,file_size_limit)
VALUES('digital-files','digital-files',false,52428800);
CREATE POLICY digital_files_admin_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id='digital-files' AND public.has_role((SELECT auth.uid()),'admin'));
CREATE POLICY digital_files_admin_read ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id='digital-files' AND public.has_role((SELECT auth.uid()),'admin'));
CREATE POLICY digital_files_purchase_read ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id='digital-files' AND EXISTS (
    SELECT 1 FROM public.digital_orders o JOIN public.digital_store_config c ON c.id
    WHERE o.user_id=(SELECT auth.uid()) AND o.object_path=storage.objects.name
      AND o.status='paid' AND o.mode=c.mode
  ));
-- No client UPDATE or DELETE policy for paid files: existing purchase snapshots stay immutable.

CREATE FUNCTION public.digital_begin_order(p_user uuid,p_product uuid,p_mode text)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE p public.digital_products%ROWTYPE; a public.digital_assets%ROWTYPE; o uuid;
BEGIN
  IF p_user IS NULL OR NOT EXISTS (SELECT 1 FROM public.digital_store_config WHERE id AND mode=p_mode) THEN
    RAISE EXCEPTION 'Store payment mode mismatch';
  END IF;
  PERFORM 1 FROM public.digital_store_config WHERE id AND selling_mode IN ('digital','hybrid') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Digital sales disabled'; END IF;
  SELECT * INTO p FROM public.digital_products WHERE id=p_product AND published FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Product unavailable'; END IF;
  SELECT id INTO o FROM public.digital_orders WHERE user_id=p_user AND product_id=p_product AND mode=p_mode;
  IF FOUND THEN RETURN o; END IF;
  SELECT * INTO a FROM public.digital_assets WHERE product_id=p_product FOR SHARE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id='digital-files' AND name=a.object_path) THEN
    RAISE EXCEPTION 'Product file unavailable';
  END IF;
  INSERT INTO public.digital_orders(user_id,product_id,title,amount_paise,mode,object_path,filename)
  VALUES(p_user,p_product,p.title,p.price_paise,p_mode,a.object_path,a.filename)
  ON CONFLICT(user_id,product_id,mode) DO NOTHING RETURNING id INTO o;
  IF o IS NULL THEN
    SELECT id INTO o FROM public.digital_orders WHERE user_id=p_user AND product_id=p_product AND mode=p_mode;
  END IF;
  RETURN o;
END $$;

CREATE FUNCTION public.digital_bind_order(p_order uuid,p_user uuid,p_provider text,p_amount bigint,p_mode text)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE o public.digital_orders%ROWTYPE;
BEGIN
  SELECT * INTO o FROM public.digital_orders WHERE id=p_order AND user_id=p_user FOR UPDATE;
  IF NOT FOUND OR o.mode IS DISTINCT FROM p_mode OR o.status NOT IN ('pending','failed')
    OR p_amount IS DISTINCT FROM o.amount_paise::bigint OR p_provider IS NULL OR p_provider !~ '^order_[A-Za-z0-9]+$'
    OR NOT EXISTS(SELECT 1 FROM public.digital_store_config WHERE id AND mode=p_mode) THEN
    RAISE EXCEPTION 'Invalid order binding';
  END IF;
  IF o.provider_order_id IS NOT NULL THEN RETURN o.provider_order_id; END IF;
  UPDATE public.digital_orders SET provider_order_id=p_provider WHERE id=o.id;
  RETURN p_provider;
END $$;

CREATE FUNCTION public.digital_settle_order(
  p_provider text,p_payment text,p_amount bigint,p_currency text,p_state text,p_mode text,
  p_order uuid DEFAULT NULL,p_user uuid DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE o public.digital_orders%ROWTYPE;
BEGIN
  SELECT * INTO o FROM public.digital_orders WHERE provider_order_id=p_provider FOR UPDATE;
  IF NOT FOUND OR o.mode IS DISTINCT FROM p_mode OR p_currency IS DISTINCT FROM 'INR'
    OR p_amount IS DISTINCT FROM o.amount_paise::bigint OR p_state IS NULL OR p_state NOT IN ('captured','failed')
    OR p_payment IS NULL OR p_payment !~ '^pay_[A-Za-z0-9]+$'
    OR (p_order IS NULL) <> (p_user IS NULL)
    OR (p_order IS NOT NULL AND (o.id<>p_order OR o.user_id<>p_user))
    OR NOT EXISTS(SELECT 1 FROM public.digital_store_config WHERE id AND mode=p_mode) THEN
    RAISE EXCEPTION 'Invalid payment evidence';
  END IF;
  IF p_state='failed' THEN
    IF o.status='pending' THEN UPDATE public.digital_orders SET status='failed' WHERE id=o.id; END IF;
    RETURN o.id;
  END IF;
  IF o.status='refunded' OR (o.provider_payment_id IS NOT NULL AND o.provider_payment_id<>p_payment) THEN
    RAISE EXCEPTION 'Conflicting or refunded payment';
  END IF;
  IF o.status<>'paid' THEN
    UPDATE public.digital_orders SET status='paid',provider_payment_id=p_payment,paid_at=now() WHERE id=o.id;
  END IF;
  RETURN o.id;
END $$;
REVOKE EXECUTE ON FUNCTION public.digital_begin_order(uuid,uuid,text),
  public.digital_bind_order(uuid,uuid,text,bigint,text),
  public.digital_settle_order(text,text,bigint,text,text,text,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.digital_begin_order(uuid,uuid,text),
  public.digital_bind_order(uuid,uuid,text,bigint,text),
  public.digital_settle_order(text,text,bigint,text,text,text,uuid,uuid) TO service_role;

-- Only selling_mode is editable through the admin UI. Payment mode is a deployment gate.
GRANT UPDATE(selling_mode) ON public.digital_store_config TO authenticated;
CREATE POLICY unified_mode_admin_update ON public.digital_store_config FOR UPDATE TO authenticated
 USING (public.has_role((SELECT auth.uid()),'admin'))
 WITH CHECK (public.has_role((SELECT auth.uid()),'admin'));

-- Lock the mode row at the physical order boundary; a rejected order rolls back all stock changes.
CREATE FUNCTION public.unified_guard_physical_order()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  PERFORM 1 FROM public.digital_store_config WHERE id AND selling_mode IN ('physical','hybrid') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Physical sales disabled'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER unified_guard_physical_order BEFORE INSERT ON public.orders
 FOR EACH ROW EXECUTE FUNCTION public.unified_guard_physical_order();
REVOKE EXECUTE ON FUNCTION public.unified_guard_physical_order() FROM PUBLIC,anon,authenticated;

-- Old experimental digital rows must never pass through physical fulfilment.
CREATE FUNCTION public.unified_guard_physical_item()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.products WHERE id=NEW.product_id AND product_type='digital') THEN
   RAISE EXCEPTION 'Digital items require digital checkout';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER unified_guard_physical_item BEFORE INSERT ON public.order_items
 FOR EACH ROW EXECUTE FUNCTION public.unified_guard_physical_item();
REVOKE EXECUTE ON FUNCTION public.unified_guard_physical_item() FROM PUBLIC,anon,authenticated;

-- Restrictive policies prevent accidental access via another permissive bucket policy.
CREATE POLICY unified_private_anon_read ON storage.objects AS RESTRICTIVE FOR SELECT TO anon
 USING (bucket_id<>'digital-files');
CREATE POLICY unified_private_read ON storage.objects AS RESTRICTIVE FOR SELECT TO authenticated
 USING (bucket_id<>'digital-files' OR (
   (SELECT auth.uid()) IS NOT NULL AND (
     public.has_role((SELECT auth.uid()),'admin') OR EXISTS (
       SELECT 1 FROM public.digital_orders o JOIN public.digital_store_config c ON c.id
       WHERE o.user_id=(SELECT auth.uid()) AND o.object_path=storage.objects.name
       AND o.status='paid' AND o.mode=c.mode
     )
   )
 ));
CREATE POLICY unified_private_anon_insert ON storage.objects AS RESTRICTIVE FOR INSERT TO anon
 WITH CHECK (bucket_id<>'digital-files');
CREATE POLICY unified_private_insert ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK (bucket_id<>'digital-files' OR public.has_role((SELECT auth.uid()),'admin'));
CREATE POLICY unified_private_update ON storage.objects AS RESTRICTIVE FOR UPDATE TO anon,authenticated
 USING (bucket_id<>'digital-files') WITH CHECK (bucket_id<>'digital-files');
CREATE POLICY unified_private_delete ON storage.objects AS RESTRICTIVE FOR DELETE TO anon,authenticated
 USING (bucket_id<>'digital-files');
