# Admin product editor

Open /admin, choose Products, then Add product or Edit. Add name, description, category, selling price, stock, optional MRP/SKU and supplier, then upload JPEG/PNG/WebP photos or add HTTPS image links. Choose a cover image and save unpublished or publish. Existing product variants and unrelated fields are not overwritten.

The editor uses the existing products columns and product-images bucket, with the signed-in user's existing admin RLS permissions. New rows explicitly start with zero reviews and zero rating. Uploads are public product media. Removing an image from the form only removes the catalogue reference, not the storage object; cancelled or unsuccessful edits may leave unused uploads for a later reviewed cleanup. Do not upload private files. Existing hosted product SELECT policy allows public reads of all rows; unpublished hides the item in normal storefront navigation but is not a confidentiality guarantee. Cost prices are intentionally not exposed in this editor until internal-field access is hardened.

Acceptance: verify as an admin that an unpublished product can be created and edited, image cover persists, duplicate slug/SKU and invalid price/stock are rejected, publication appears in catalogue, and non-admin users cannot write products or upload images. Use approved test data; do not publish fictitious listings.
