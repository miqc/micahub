import assert from "node:assert/strict";
import { test } from "node:test";

import { PROVIDERS, providerById } from "../src/lib/providers.ts";

test("InferHub é o provedor configurável de hoje", () => {
  const inferhub = providerById("inferhub");
  assert.ok(inferhub);
  assert.equal(inferhub.available, true);
  assert.match(inferhub.keyHint, /^sk-airo-/);
});

test("ids são únicos e normalizados", () => {
  const ids = PROVIDERS.map((provider) => provider.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.equal(id, id.toLowerCase());
});

test("provedor desconhecido não resolve", () => {
  assert.equal(providerById("openai"), undefined);
});
