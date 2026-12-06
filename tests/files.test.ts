import assert from "node:assert/strict";
import { test } from "node:test";

import {
  attachmentCards,
  fileName,
  fileTypeLabel,
  isPreviewable,
} from "../src/lib/files.ts";
import type { TurnFile } from "../src/types.ts";

/**
 * Cartões de anexo: nome, tipo e formato vêm do caminho do arquivo; o clique
 * só existe para os tipos que o Preview do MicaHub renderiza.
 */
const turnFile = (rel: string, op: "create" | "update" = "create"): TurnFile => ({
  path: `C:/ws/${rel}`,
  rel,
  op,
  size: 10,
});

test("nome e rótulo de tipo por extensão", () => {
  assert.equal(fileName("C:\\ws\\docs\\Atestado.PDF"), "Atestado.PDF");
  assert.equal(fileTypeLabel("atestado.pdf"), "Documento · PDF");
  assert.equal(fileTypeLabel("index.html"), "Página · HTML");
  assert.equal(fileTypeLabel("foto.png"), "Imagem · PNG");
  assert.equal(fileTypeLabel("notas.md"), "Texto · Markdown");
  assert.equal(fileTypeLabel("README"), "Arquivo");
});

test("só os tipos que o Preview serve são clicáveis", () => {
  assert.equal(isPreviewable("index.html"), true);
  assert.equal(isPreviewable("ATESTADO.PDF"), true);
  assert.equal(isPreviewable("foto.webp"), true);
  assert.equal(isPreviewable("notas.md"), false);
  assert.equal(isPreviewable("planilha.xlsx"), false);
});

test("cartões mostram só arquivos criados, sem repetir", () => {
  const { cards, hidden } = attachmentCards([
    turnFile("atestado.pdf"),
    turnFile("atestado.pdf"),
    turnFile("index.html"),
    turnFile("estilo.css", "update"),
  ]);
  assert.deepEqual(cards.map((card) => card.rel), ["atestado.pdf", "index.html"]);
  assert.equal(hidden, 0);
});

test("lista longa é limitada e informa o restante", () => {
  const files = Array.from({ length: 10 }, (_, index) => turnFile(`f${index}.png`));
  const { cards, hidden } = attachmentCards(files, 4);
  assert.equal(cards.length, 4);
  assert.equal(hidden, 6);
});

test("sem arquivos não há cartões", () => {
  assert.deepEqual(attachmentCards(undefined), { cards: [], hidden: 0 });
  assert.deepEqual(attachmentCards([]), { cards: [], hidden: 0 });
});
