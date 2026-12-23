import assert from "node:assert/strict";
import { test } from "node:test";
import { miniSerializeError } from "@reduxjs/toolkit";
import { rejectionMessage } from "./rejection-message";

test("shows the message of an unwrapped thunk rejection", () => {
  const rejected = miniSerializeError(new Error("Failed to fetch recordings: 503"));
  assert.equal(rejectionMessage(rejected, "fallback"), "Failed to fetch recordings: 503");
  assert.notEqual(String(rejected), "Failed to fetch recordings: 503");
});

test("shows the message of an Error", () => {
  assert.equal(rejectionMessage(new TypeError("Failed to fetch"), "fallback"), "Failed to fetch");
});

test("falls back when there is no message", () => {
  assert.equal(rejectionMessage({}, "fallback"), "fallback");
  assert.equal(rejectionMessage(new Error(""), "fallback"), "fallback");
  assert.equal(rejectionMessage(undefined, "fallback"), "fallback");
  assert.equal(rejectionMessage({ message: 42 }, "fallback"), "fallback");
});
