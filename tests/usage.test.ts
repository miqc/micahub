import assert from "node:assert/strict";
import { test } from "node:test";

import { formatCost, formatTokens, share } from "../src/lib/usage.ts";

test("tokens em escala legível", () => {
  assert.equal(formatTokens(0), "0");
  assert.equal(formatTokens(999), "999");
  assert.equal(formatTokens(1500), "1,5 mil");
  assert.equal(formatTokens(96667391), "96,7 mi");
  assert.equal(formatTokens(2706284133), "2,71 bi");
});

test("custo mantém precisão de fração de centavo", () => {
  assert.equal(formatCost(0), "US$ 0");
  assert.equal(formatCost(2.2234), "US$ 2,22");
  assert.equal(formatCost(0.4286), "US$ 0,429");
  assert.equal(formatCost(0.006), "US$ 0,0060");
});

test("fatia do total é limitada entre 0 e 1", () => {
  assert.equal(share(50, 100), 0.5);
  assert.equal(share(150, 100), 1);
  assert.equal(share(10, 0), 0);
});
