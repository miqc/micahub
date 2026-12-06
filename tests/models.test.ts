import assert from "node:assert/strict";
import { test } from "node:test";

import {
  filterCatalog,
  formatMtok,
  modelKey,
  sortCatalog,
  toggleStack,
} from "../src/lib/models.ts";
import type { CatalogModel } from "../src/types.ts";

function model(overrides: Partial<CatalogModel>): CatalogModel {
  return {
    id: "m",
    name: "Modelo",
    provider: "inferhub",
    upstream: "Upstream",
    upstreamPrefix: "up",
    kind: "alias",
    contextWindow: null,
    maxOutputTokens: null,
    modalities: ["text"],
    reasoningLevels: [],
    supportsCache: false,
    cacheHitRate: null,
    input: 1,
    output: 2,
    inputTiers: [],
    outputTiers: [],
    availableProviders: 0,
    officialInput: 4,
    officialOutput: 8,
    available: true,
    free: false,
    ...overrides,
  };
}

test("stack alterna sem duplicar e preserva a ordem de escolha", () => {
  assert.deepEqual(toggleStack([], "a"), ["a"]);
  assert.deepEqual(toggleStack(["a", "b"], "b"), ["a"]);
  assert.deepEqual(toggleStack(["a", "b"], "c"), ["a", "b", "c"]);
});

test("preço por Mtok mantém precisão de fração de centavo", () => {
  assert.equal(formatMtok(2.5), "US$ 2,50");
  assert.equal(formatMtok(0.0843), "US$ 0,084");
  assert.equal(formatMtok(0.0008), "US$ 0,0008");
  assert.equal(formatMtok(0), "—");
  assert.equal(formatMtok(null), "—");
});

test("filtro combina busca, upstream e stack", () => {
  const models = [
    model({ id: "claude-x", name: "Claude X", upstream: "Anthropic" }),
    model({
      id: "ant/claude-x",
      name: "Claude X",
      upstream: "Anthropic",
      kind: "route",
    }),
    model({ id: "glm-5", name: "GLM 5", upstream: "Zhipu" }),
  ];
  const stack = new Set(["claude-x"]);
  const ids = (filtered: CatalogModel[]) => filtered.map((item) => item.id);

  assert.deepEqual(
    ids(filterCatalog(models, { query: "ant/", upstream: "", onlyStack: false, stack })),
    ["ant/claude-x"],
  );
  assert.deepEqual(
    ids(filterCatalog(models, { query: "", upstream: "Zhipu", onlyStack: false, stack })),
    ["glm-5"],
  );
  assert.deepEqual(
    ids(filterCatalog(models, { query: "", upstream: "", onlyStack: true, stack })),
    ["claude-x"],
  );
});

test("favoritos distinguem provedores com o mesmo modelo", () => {
  const models = [
    model({ id: "deepseek", name: "DeepSeek", provider: "inferhub" }),
    model({ id: "deepseek", name: "DeepSeek", provider: "outro" }),
  ];
  const favorites = new Set([modelKey(models[1])]);
  const filtered = filterCatalog(models, {
    query: "",
    upstream: "",
    onlyStack: false,
    stack: new Set(),
    favorites,
    onlyFavorites: true,
  });
  assert.deepEqual(
    filtered.map((item) => item.provider),
    ["outro"],
  );
});

test("ordena por menor preço e por disponibilidade", () => {
  const models = [
    model({ id: "b", name: "B", input: 2, availableProviders: 3 }),
    model({ id: "a", name: "A", input: 1, availableProviders: 1 }),
    model({ id: "c", name: "C", input: null, availableProviders: 9 }),
  ];
  assert.deepEqual(
    sortCatalog(models, "cheapest", new Map()).map((item) => item.id),
    ["a", "b", "c"],
  );
  assert.deepEqual(
    sortCatalog(models, "available", new Map()).map((item) => item.id),
    ["c", "b", "a"],
  );
});
