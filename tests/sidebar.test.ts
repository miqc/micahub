import assert from "node:assert/strict";
import { test } from "node:test";

import {
  clampSidebarWidth,
  maxSidebarWidth,
  readSidebarWidth,
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
} from "../src/lib/sidebar.ts";

/**
 * Largura do histórico: entre um mínimo legível e um teto que deixa a conversa
 * utilizável. Valor inválido nunca quebra o layout — cai no padrão.
 */
test("largura fica entre o mínimo e o teto do produto", () => {
  assert.equal(clampSidebarWidth(120, 1440), SIDEBAR_MIN);
  assert.equal(clampSidebarWidth(320, 1440), 320);
  assert.equal(clampSidebarWidth(900, 1920), SIDEBAR_MAX);
});

test("janela estreita reduz o teto para a conversa caber", () => {
  // 800 px de janela: 800 - 520 = 280.
  assert.equal(maxSidebarWidth(800), 280);
  assert.equal(clampSidebarWidth(460, 800), 280);
  // Abaixo do mínimo útil, o mínimo vence (a conversa encolhe junto).
  assert.equal(maxSidebarWidth(500), SIDEBAR_MIN);
});

test("valor guardado inválido cai no padrão", () => {
  assert.equal(readSidebarWidth(null), SIDEBAR_DEFAULT);
  assert.equal(readSidebarWidth(""), SIDEBAR_DEFAULT);
  assert.equal(readSidebarWidth("abc"), SIDEBAR_DEFAULT);
  assert.equal(readSidebarWidth("-40"), SIDEBAR_DEFAULT);
  assert.equal(readSidebarWidth("0"), SIDEBAR_DEFAULT);
  assert.equal(readSidebarWidth("342.6"), 343);
});

test("viewport desconhecido não inventa limite", () => {
  assert.equal(maxSidebarWidth(0), SIDEBAR_MAX);
  assert.equal(maxSidebarWidth(Number.NaN), SIDEBAR_MAX);
});
