import assert from "node:assert/strict";
import { test } from "node:test";

import { previewMatches } from "../src/lib/preview.ts";

/**
 * Regra de propriedade do Preview: os identificadores acompanham todo evento,
 * e só o estado da conversa em foco pode tocar no painel. É o que impede um
 * evento atrasado do chat A de sobrescrever o preview do chat B.
 */
const state = (projectId: string, chatId: string) => ({ projectId, chatId });

test("estado da conversa em foco é aceito", () => {
  assert.equal(previewMatches(state("proj-a", "chat-a"), "proj-a", "chat-a"), true);
});

test("evento de outro chat nunca atualiza o painel", () => {
  assert.equal(previewMatches(state("proj-a", "chat-a"), "proj-a", "chat-b"), false);
  assert.equal(previewMatches(state("proj-a", "chat-b"), "proj-a", "chat-a"), false);
});

test("evento de outro projeto é descartado", () => {
  assert.equal(previewMatches(state("proj-b", "chat-a"), "proj-a", "chat-a"), false);
});

test("sem conversa selecionada nenhum conteúdo é aceito", () => {
  assert.equal(previewMatches(state("proj-a", "chat-a"), "proj-a", null), false);
  assert.equal(previewMatches(state("", ""), null, null), false);
});

test("estado sem identificadores não é aceito", () => {
  assert.equal(previewMatches(state("", ""), "proj-a", "chat-a"), false);
});

import { previewSupersedes } from "../src/lib/preview.ts";

const rev = (revision: number, status: "ready" | "empty" | "error" = "ready") => ({
  projectId: "proj-a",
  chatId: "chat-a",
  revision,
  status,
});

test("revisão mais nova substitui a anterior da mesma conversa", () => {
  assert.equal(previewSupersedes(rev(1), rev(2)), true);
});

test("resposta atrasada com revisão antiga é descartada", () => {
  assert.equal(previewSupersedes(rev(3), rev(2)), false);
});

test("erro é sempre mostrado, mesmo com revisão menor", () => {
  assert.equal(previewSupersedes(rev(3), rev(0, "error")), true);
});

test("trocar de conversa sempre substitui o estado", () => {
  assert.equal(
    previewSupersedes(rev(3), { ...rev(1), chatId: "chat-b" }),
    true,
  );
});

test("estado vazio limpa um preview pronto mesmo com revisão zerada", () => {
  assert.equal(previewSupersedes(rev(5), rev(0, "empty")), true);
});
