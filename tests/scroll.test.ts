import assert from "node:assert/strict";
import { test } from "node:test";

import {
  distanceToEnd,
  nextFollow,
  nextShowJump,
} from "../src/lib/scroll.ts";

/**
 * Acompanhamento da conversa: quem decide é o gesto do usuário, não a
 * distância medida depois que o conteúdo cresceu. Era essa medição que
 * desligava a rolagem sozinha durante o streaming.
 */
const box = (scrollHeight: number, scrollTop: number, clientHeight = 600) => ({
  scrollHeight,
  scrollTop,
  clientHeight,
});

test("distância até o fim considera altura, posição e área visível", () => {
  assert.equal(distanceToEnd(box(2000, 1400)), 0);
  assert.equal(distanceToEnd(box(2000, 400)), 1000);
});

test("no fim, o acompanhamento fica ligado mesmo sem gesto", () => {
  assert.equal(nextFollow(true, { movedUp: false, distance: 0 }), true);
  // Conteúdo encolhendo clampa a rolagem para cima: continua no fim.
  assert.equal(nextFollow(true, { movedUp: true, distance: 12 }), true);
});

test("rolar para cima desliga o acompanhamento", () => {
  assert.equal(nextFollow(true, { movedUp: true, distance: 900 }), false);
});

test("sem gesto para cima, crescer o conteúdo não desliga nada", () => {
  // O conteúdo cresceu entre o pedido de rolagem e o evento: a distância
  // passou do limite, mas ninguém rolou para cima.
  assert.equal(nextFollow(true, { movedUp: false, distance: 1200 }), true);
  // E quem já tinha saído do fim continua fora.
  assert.equal(nextFollow(false, { movedUp: false, distance: 1200 }), false);
});

test("voltar ao fim religa o acompanhamento", () => {
  assert.equal(nextFollow(false, { movedUp: false, distance: 40 }), true);
});

test("atalho de ir ao fim tem histerese", () => {
  // Aparece só depois de subir de verdade.
  assert.equal(nextShowJump(false, 150), false);
  assert.equal(nextShowJump(false, 260), true);
  // Some assim que volta ao fim, não a 220 px dele.
  assert.equal(nextShowJump(true, 100), true);
  assert.equal(nextShowJump(true, 60), false);
});
