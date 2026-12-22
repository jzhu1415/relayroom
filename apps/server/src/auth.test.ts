import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { extractBearerToken, hashToken, timingSafeEqual } from "./auth.js";

describe("auth helpers", () => {
  it("hashes tokens deterministically with SHA-256 hex", async () => {
    const h1 = await hashToken("secret-token");
    const h2 = await hashToken("secret-token");
    const h3 = await hashToken("other-token");
    assert.equal(h1.length, 64);
    assert.equal(h1, h2);
    assert.notEqual(h1, h3);
  });

  it("compares strings in constant time", () => {
    assert.equal(timingSafeEqual("abc", "abc"), true);
    assert.equal(timingSafeEqual("abc", "abd"), false);
    assert.equal(timingSafeEqual("abc", "abcd"), false);
  });

  it("extracts bearer token from header or query", () => {
    assert.equal(extractBearerToken("Bearer my-tok", undefined), "my-tok");
    assert.equal(extractBearerToken(undefined, "ws-tok"), "ws-tok");
    assert.equal(extractBearerToken("Basic abc", undefined), null);
    assert.equal(extractBearerToken(undefined, undefined), null);
  });
});
