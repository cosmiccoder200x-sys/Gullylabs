-- Forward-only unified-store integrity repair. No production data deletion.
-- Browser validation is not an authorization boundary: enforce file and publication readiness.
CREATE FUNCTION public.guard_digital_asset()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF NEW.object_path !~ ('^'||NEW.product_id::text||'/[0-9a-f-]{36}\.(pdf|zip|xlsx|csv|docx|pptx|txt|md)$')
    OR NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='digital-files' AND name=NEW.object_path)
  THEN RAISE EXCEPTION 'Attach an existing private downloadable file'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_digital_asset BEFORE INSERT OR UPDATE ON public.digital_assets
 FOR EACH ROW EXECUTE FUNCTION public.guard_digital_asset();
REVOKE EXECUTE ON FUNCTION public.guard_digital_asset() FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.guard_digital_publish()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF NEW.published AND (
    length(trim(NEW.description))=0 OR length(trim(NEW.license))=0 OR
    NOT EXISTS(SELECT 1 FROM public.digital_assets a JOIN storage.objects o
      ON o.bucket_id='digital-files' AND o.name=a.object_path WHERE a.product_id=NEW.id)
  ) THEN RAISE EXCEPTION 'A published product requires a description, licence and private file'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_digital_publish BEFORE INSERT OR UPDATE ON public.digital_products
 FOR EACH ROW EXECUTE FUNCTION public.guard_digital_publish();
REVOKE EXECUTE ON FUNCTION public.guard_digital_publish() FROM PUBLIC,anon,authenticated;

-- Existing public product bucket remains unchanged. Digital payloads must stay private.
UPDATE storage.buckets SET public=false, allowed_mime_types=ARRAY['application/octet-stream']
 WHERE id='digital-files';

-- Reject invalid COD purchases before the checkout transaction commits.
-- A zero minimum permits all positive subtotals; the rule is measured before shipping and discount.
CREATE FUNCTION public.guard_cod_minimum()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE minimum numeric;
BEGIN
  IF NEW.payment_method='cod' THEN
    SELECT cod_min_order_value INTO minimum FROM public.shipping_config
      WHERE is_active ORDER BY updated_at DESC NULLS LAST,id LIMIT 1 FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Shipping configuration unavailable'; END IF;
    IF NEW.subtotal < COALESCE(minimum,0) THEN RAISE EXCEPTION 'Cart is below the minimum COD subtotal'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_cod_minimum BEFORE INSERT ON public.orders
 FOR EACH ROW EXECUTE FUNCTION public.guard_cod_minimum();
REVOKE EXECUTE ON FUNCTION public.guard_cod_minimum() FROM PUBLIC,anon,authenticated;

-- Match server and browser shipping preview; fail closed if config is missing.
CREATE OR REPLACE FUNCTION public.calculate_shipping(p_subtotal numeric)
RETURNS numeric LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE base numeric; threshold numeric;
BEGIN
  IF p_subtotal IS NULL OR p_subtotal<0 THEN RAISE EXCEPTION 'Invalid subtotal'; END IF;
  SELECT base_shipping_charge,free_shipping_threshold INTO base,threshold
    FROM public.shipping_config WHERE is_active ORDER BY updated_at DESC NULLS LAST,id LIMIT 1;
  IF NOT FOUND OR base IS NULL OR threshold IS NULL OR base<0 OR threshold<0
    THEN RAISE EXCEPTION 'Shipping configuration unavailable'; END IF;
  IF p_subtotal=0 OR p_subtotal>=threshold THEN RETURN 0; END IF;
  RETURN base;
END $$;
-- Existing active config values must be nonnegative; do not silently fix data.
ALTER TABLE public.shipping_config ADD CONSTRAINT unified_shipping_nonnegative
 CHECK(base_shipping_charge>=0 AND free_shipping_threshold>=0 AND COALESCE(cod_min_order_value,0)>=0);
