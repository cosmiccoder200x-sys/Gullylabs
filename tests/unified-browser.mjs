// Real browser and local Supabase Auth/REST/Storage; no live Razorpay requests.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createClient } from "@supabase/supabase-js";
import { readFile } from "node:fs/promises";

const api = process.env.VITE_SUPABASE_URL;
assert.match(api ?? "", /^http:\/\/(127\.0\.0\.1|localhost):\d+$/);
const origin = "http://127.0.0.1:4173";
const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const serviceKey = process.env.GULLY_LOCAL_SERVICE_KEY;
assert.ok(key && serviceKey && process.env.GULLY_BROWSER_MODULES);
const require = createRequire(process.env.GULLY_BROWSER_MODULES + "/package.json");
const { chromium } = require("playwright");
const service = createClient(api, serviceKey, { auth: { persistSession: false } });
const adminEmail = "browser-admin@example.invalid";
const buyerEmail = "browser-buyer@example.invalid";
const password = "LocalFixtureOnly!234";
const must = (result) => {
  if (result.error) throw new Error(result.error.message);
  return result.data;
};

const admin = must(
  await service.auth.admin.createUser({ email: adminEmail, password, email_confirm: true }),
).user;
const buyer = must(
  await service.auth.admin.createUser({ email: buyerEmail, password, email_confirm: true }),
).user;
must(await service.from("user_roles").insert({ user_id: admin.id, role: "admin" }));
must(
  await service.from("digital_store_config").update({ selling_mode: "physical" }).eq("id", true),
);

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
// Only report HTTP status and pathname, never auth headers or response bodies.
page.on("response", (response) => {
  const url = new URL(response.url());
  if (url.origin === api && url.pathname.startsWith("/auth/v1/")) {
    console.log("Local auth response:", response.status(), url.pathname);
  }
  if (
    url.origin === api &&
    /^(\/rest\/v1\/digital_|\/storage\/v1\/object\/digital-files\/)/.test(url.pathname)
  ) {
    console.log("Local digital API:", response.request().method(), response.status(), url.pathname);
  }
});
await context.route("**/*", (route) => {
  const url = new URL(route.request().url());
  if (["127.0.0.1", "localhost"].includes(url.hostname)) return route.continue();
  return route.abort();
});
const login = async (email) => {
  await page.goto(origin + "/auth?redirect=%2Fadmin");
  await page.locator("#auth-email").fill(email);
  await page.locator("#auth-password").fill(password);
  const tokenResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.origin === api && url.pathname === "/auth/v1/token";
  });
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  assert.equal((await tokenResponse).status(), 200, "Local password sign-in failed");
  await page.waitForURL("**/admin");
};
const selectMode = async (mode) => {
  const radio = page.getByRole("radio", { name: new RegExp("^" + mode, "i") });
  await radio.check();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Save selling mode" }).click();
  await page.getByText("Store mode updated", { exact: true }).waitFor();
  const stored = must(await service.from("digital_store_config").select("selling_mode").single());
  assert.equal(stored.selling_mode, mode);
  await page.reload();
  await radio.waitFor();
  assert.equal(await radio.isChecked(), true);
};
try {
  await login(adminEmail);
  await page.getByRole("heading", { name: "Store selling mode" }).waitFor();
  for (const [source, target] of [
    ["physical", "digital"],
    ["digital", "hybrid"],
    ["hybrid", "physical"],
    ["physical", "hybrid"],
    ["hybrid", "digital"],
    ["digital", "physical"],
  ]) {
    assert.equal(
      await page.getByRole("radio", { name: new RegExp("^" + source, "i") }).isChecked(),
      true,
    );
    await selectMode(target);
    console.log("Browser transition:", source, "->", target);
  }
  await selectMode("digital");
  await page.getByRole("tab", { name: "Digital products", exact: true }).click();
  await page.getByRole("button", { name: "Add product", exact: true }).click();
  await page.locator("#title").fill("Browser digital fixture");
  await page.locator("#description").fill("Synthetic digital product used only in local tests.");
  await page.locator("#price").fill("99");
  await page.locator("#file").setInputFiles({
    name: "fixture.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Gullylabs local test file"),
  });
  await page.getByRole("checkbox", { name: "Publish product" }).check();
  const uploads = [];
  const recordUpload = (response) => {
    const url = new URL(response.url());
    if (
      url.origin === api &&
      url.pathname.startsWith("/storage/v1/object/digital-files/") &&
      response.request().method() === "POST"
    ) {
      uploads.push({
        status: response.status(),
        contentType: response.request().headers()["content-type"],
      });
    }
  };
  page.on("response", recordUpload);
  await page.getByRole("button", { name: "Save and publish" }).click();
  try {
    await page
      .getByText("Product published", { exact: true })
      .or(page.getByTestId("digital-save-error"))
      .first()
      .waitFor();
    const failure = page.getByTestId("digital-save-error");
    if (await failure.count()) assert.fail(await failure.innerText());
    assert.equal(uploads.length, 1, "Expected one private upload");
    assert.ok(uploads[0].status >= 200 && uploads[0].status < 300, "Private upload failed");
    assert.equal(uploads[0].contentType, "application/octet-stream");
  } finally {
    page.off("response", recordUpload);
  }
  const product = must(
    await service
      .from("digital_products")
      .select("id,published")
      .eq("slug", "browser-digital-fixture")
      .single(),
  );
  assert.equal(product.published, true);
  await page.locator("header").getByRole("button", { name: "Sign out", exact: true }).click();
  await page.waitForURL(origin + "/");
  await login(buyerEmail);
  await page.getByRole("heading", { name: "Admin Only" }).waitFor();
  assert.equal(await page.getByRole("heading", { name: "Store selling mode" }).count(), 0);
  const buyerClient = createClient(api, key, { auth: { persistSession: false } });
  must(await buyerClient.auth.signInWithPassword({ email: buyerEmail, password }));
  const denied = await buyerClient
    .from("digital_store_config")
    .update({ selling_mode: "physical" })
    .eq("id", true)
    .select("selling_mode");
  assert.ok(denied.error || denied.data.length === 0);
  assert.equal(
    must(await service.from("digital_store_config").select("selling_mode").single()).selling_mode,
    "digital",
  );
  await page.goto(origin + "/digital");
  await page.getByRole("heading", { name: "Browser digital fixture" }).waitFor();
  const orderId = must(
    await service.rpc("digital_begin_order", {
      p_user: buyer.id,
      p_product: product.id,
      p_mode: "test",
    }),
  );
  const asset = must(
    await service
      .from("digital_assets")
      .select("object_path")
      .eq("product_id", product.id)
      .single(),
  );
  const before = await buyerClient.storage
    .from("digital-files")
    .createSignedUrl(asset.object_path, 60);
  assert.ok(before.error, "Unpaid customer received a signed URL");
  must(
    await service.rpc("digital_bind_order", {
      p_order: orderId,
      p_user: buyer.id,
      p_provider: "order_browserfixture",
      p_amount: 9900,
      p_mode: "test",
    }),
  );
  // Simulated captured evidence at the database boundary, never a real provider transaction.
  must(
    await service.rpc("digital_settle_order", {
      p_provider: "order_browserfixture",
      p_payment: "pay_browserfixture",
      p_amount: 9900,
      p_currency: "INR",
      p_state: "captured",
      p_mode: "test",
    }),
  );
  await page.goto(origin + "/account#downloads");
  await page.getByRole("heading", { name: "My library" }).waitFor();
  const downloadEvent = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download", exact: true }).click();
  const download = await downloadEvent;
  assert.equal(await download.failure(), null);
  assert.equal(await readFile(await download.path(), "utf8"), "Gullylabs local test file");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + "/digital");
  await page.getByRole("heading", { name: "Browser digital fixture" }).waitFor();
  await page.getByRole("button", { name: "Toggle theme" }).click();
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2),
    true,
    "Mobile digital catalogue overflows",
  );
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.waitForURL(origin + "/");
  await login(adminEmail);
  await page.getByRole("heading", { name: "Store selling mode" }).waitFor();
  assert.equal(await page.getByRole("radio", { name: /^digital/i }).isChecked(), true);
  assert.equal(await page.locator("#merchant-section").isVisible(), true);
  console.log(
    "Verified local login, persistence, authorization, publication, simulated settlement, download and mobile rendering",
  );
} finally {
  await browser.close();
}
