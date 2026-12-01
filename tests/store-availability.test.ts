import test from "node:test";
import assert from "node:assert/strict";
import { storeAvailability } from "../src/lib/store-availability.ts";

test("missing configuration preserves recovery access without enabling new checkout", () => {
  assert.deepEqual(storeAvailability(undefined, false), {
    ready: false,
    digitalOnly: false,
    hybrid: false,
    blockCheckout: true,
  });
});

test("configuration errors reject stale modes", () => {
  for (const mode of ["physical", "digital", "hybrid"] as const) {
    assert.equal(storeAvailability(mode, true).blockCheckout, true);
    assert.equal(storeAvailability(mode, true).ready, false);
  }
});

test("valid modes retain their existing behaviour", () => {
  assert.equal(storeAvailability("physical", false).blockCheckout, false);
  assert.equal(storeAvailability("digital", false).digitalOnly, true);
  assert.equal(storeAvailability("digital", false).blockCheckout, true);
  assert.equal(storeAvailability("hybrid", false).hybrid, true);
  assert.equal(storeAvailability("hybrid", false).blockCheckout, false);
});
