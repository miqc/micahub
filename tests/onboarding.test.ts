import assert from "node:assert/strict";
import { test } from "node:test";

import {
  capabilitiesOf,
  filterStackCatalog,
  initialStep,
  upstreamOptions,
  virtualWindow,
} from "../src/lib/onboarding.ts";
import type { CatalogModel } from "../src/types.ts";

function model(overrides: Partial<CatalogModel>): CatalogModel {
  return {
    id: "m",
    name: "Modelo",
    provider: "inferhub",
    upstream: "Upstream",
    upstreamPrefix: "up",
    kind: "route",
    contextWindow: 128000,
    maxOutputTokens: 8192,
    modalities: ["text"],
    reasoningLevels: [],
    supportsCache: false,
    cacheHitRate: null,
    input: 1,
    output: 2,
    officialInput: null,
    officialOutput: null,
    available: true,
    free: false,
    ...overrides,
  };
}

test("primeira abertura começa pelas boas-vindas", () => {
  assert.equal(
    initialStep({ completed: false, keyConfigured: false, stackLen: 0 }),
    "welcome",
  );
});

test("quem já tem chave e nenhum modelo vai direto ao stack", () => {
  assert.equal(
    initialStep({ completed: false, keyConfigured: true, stackLen: 0 }),
    "stack",
  );
});

test("chave removida volta só à etapa de conexão", () => {
  assert.equal(
    initialStep({ completed: false, keyConfigured: false, stackLen: 3 }),
    "key",
  );
});

test("configuração completa não abre o onboarding", () => {
  assert.equal(
    initialStep({ completed: false, keyConfigured: true, stackLen: 2 }),
    null,
  );
});

test("concluída uma vez, a experiência não volta", () => {
  assert.equal(
    initialStep({ completed: true, keyConfigured: false, stackLen: 0 }),
    null,
  );
});

test("capacidades saem apenas dos metadados do catálogo", () => {
  assert.deepEqual(capabilitiesOf(model({})), []);
  assert.deepEqual(
    capabilitiesOf(
      model({
        reasoningLevels: ["high"],
        modalities: ["text", "image"],
        supportsCache: true,
        free: true,
      }),
    ),
    ["reasoning", "vision", "free", "cache"],
  );
  // Modalidade desconhecida não vira "visão".
  assert.deepEqual(capabilitiesOf(model({ modalities: ["text", "audio"] })), []);
});

test("busca olha nome, id, provedor e prefixo", () => {
  const models = [
    model({ id: "claude-sonnet", name: "Claude Sonnet", upstream: "Anthropic" }),
    model({ id: "gpt-5", name: "GPT-5", upstream: "OpenAI", upstreamPrefix: "oai" }),
  ];
  const find = (query: string) =>
    filterStackCatalog(models, {
      query,
      upstream: "",
      capabilities: new Set(),
    }).map((item) => item.id);

  assert.deepEqual(find("sonnet"), ["claude-sonnet"]);
  assert.deepEqual(find("gpt"), ["gpt-5"]);
  assert.deepEqual(find("openai"), ["gpt-5"]);
  assert.deepEqual(find("oai"), ["gpt-5"]);
  assert.deepEqual(find("  CLAUDE  "), ["claude-sonnet"]);
  assert.deepEqual(find("inexistente"), []);
  assert.equal(find("").length, 2);
});

test("filtros de capacidade exigem todas as marcadas", () => {
  const models = [
    model({ id: "a", reasoningLevels: ["high"] }),
    model({ id: "b", reasoningLevels: ["high"], modalities: ["text", "image"] }),
    model({ id: "c", modalities: ["text", "image"] }),
  ];
  const filter = (caps: ("reasoning" | "vision")[]) =>
    filterStackCatalog(models, {
      query: "",
      upstream: "",
      capabilities: new Set(caps),
    }).map((item) => item.id);

  assert.deepEqual(filter(["reasoning"]), ["a", "b"]);
  assert.deepEqual(filter(["vision"]), ["b", "c"]);
  assert.deepEqual(filter(["reasoning", "vision"]), ["b"]);
});

test("filtro de provedor combina com a busca", () => {
  const models = [
    model({ id: "x", upstream: "OpenAI" }),
    model({ id: "y", upstream: "Anthropic" }),
  ];
  assert.deepEqual(
    filterStackCatalog(models, {
      query: "",
      upstream: "Anthropic",
      capabilities: new Set(),
    }).map((item) => item.id),
    ["y"],
  );
  assert.deepEqual(upstreamOptions(models), ["Anthropic", "OpenAI"]);
});

test("janela virtual cobre o visível com folga e mantém a altura total", () => {
  const row = 56;
  const viewport = 280;

  const first = virtualWindow(100, row, viewport, 0, 2);
  assert.equal(first.start, 0);
  assert.equal(first.end, 7); // 5 visíveis + 2 de folga
  assert.equal(first.paddingTop, 0);
  assert.equal(first.paddingBottom, (100 - 7) * row);

  const middle = virtualWindow(100, row, viewport, 56 * 40, 2);
  assert.equal(middle.start, 38);
  assert.equal(middle.end, 47);
  assert.equal(
    middle.paddingTop + (middle.end - middle.start) * row + middle.paddingBottom,
    100 * row,
  );

  const last = virtualWindow(100, row, viewport, 56 * 200, 2);
  assert.equal(last.end, 100);
  assert.equal(last.paddingBottom, 0);
});

test("janela virtual de lista vazia não renderiza nada", () => {
  assert.deepEqual(virtualWindow(0, 56, 280, 0), {
    start: 0,
    end: 0,
    paddingTop: 0,
    paddingBottom: 0,
  });
});
