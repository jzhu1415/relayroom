import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatSendError } from "./wake-email.js";

describe("formatSendError", () => {
  it("explains unverified recipient addresses on Workers Free", () => {
    const err = Object.assign(new Error("Destination address is not verified"), {
      code: "E_RECIPIENT_PLAN_RESTRICTED",
    });
    const formatted = formatSendError(err);
    assert.equal(formatted.code, "E_RECIPIENT_PLAN_RESTRICTED");
    assert.match(formatted.reason, /Destination Addresses/);
  });

  it("explains unverified sender domain/address", () => {
    const err = Object.assign(new Error("Sender not verified"), {
      code: "E_SENDER_NOT_VERIFIED",
    });
    const formatted = formatSendError(err);
    assert.equal(formatted.code, "E_SENDER_NOT_VERIFIED");
    assert.match(formatted.reason, /allowed_sender_addresses/);
  });

  it("explains suppressed recipients and daily limits", () => {
    assert.match(
      formatSendError(new Error("Recipient address is suppressed")).reason,
      /抑制列表/,
    );
    assert.match(
      formatSendError(new Error("E_DAILY_LIMIT_EXCEEDED")).reason,
      /配额/,
    );
  });
});
