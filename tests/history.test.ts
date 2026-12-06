import assert from "node:assert/strict";
import { test } from "node:test";

import {
  FILTER_ALL,
  FILTER_PINNED,
  categoryCounts,
  dateSections,
  filterKey,
  historySections,
  sameFilter,
} from "../src/lib/history.ts";
import type { ChatCategory, SessionSummary } from "../src/types.ts";

const DAY = 86_400_000;
const now = Date.now();

const session = (over: Partial<SessionSummary>): SessionSummary => ({
  id: "s",
  path: "C:/p/s.jsonl",
  title: "Conversa",
  cwd: "C:/p",
  updatedAt: now,
  ...over,
});

const category = (id: string, name: string): ChatCategory => ({
  id,
  name,
  createdAt: 1,
});

const labels = (sections: { label: string }[]) => sections.map((s) => s.label);
const titles = (sections: { items: SessionSummary[] }[]) =>
  sections.flatMap((section) => section.items.map((item) => item.title));

test("fixadas vêm primeiro e não se repetem nos grupos por data", () => {
  const sections = historySections(
    [
      session({ path: "a", title: "Antiga", updatedAt: now - 20 * DAY }),
      session({ path: "b", title: "Fixada", pinned: true, updatedAt: now - 30 * DAY }),
      session({ path: "c", title: "Recente" }),
    ],
    [],
    FILTER_ALL,
    "",
  );

  assert.deepEqual(labels(sections), ["Fixadas", "Hoje", "Mais antigas"]);
  assert.deepEqual(titles(sections), ["Fixada", "Recente", "Antiga"]);
  assert.equal(sections[0].pinned, true);
});

test("filtro de fixadas mostra só o que está fixado", () => {
  const sessions = [
    session({ path: "a", title: "Solta" }),
    session({ path: "b", title: "Fixada", pinned: true }),
  ];
  const pinned = historySections(sessions, [], FILTER_PINNED, "");
  assert.deepEqual(titles(pinned), ["Fixada"]);

  assert.deepEqual(
    historySections([session({ path: "a" })], [], FILTER_PINNED, ""),
    [],
  );
});

test("filtro de categoria mantém o agrupamento por período", () => {
  const categories = [category("cat-1", "Trabalho")];
  const sections = historySections(
    [
      session({ path: "a", title: "Hoje", category: "cat-1" }),
      session({ path: "b", title: "Semana", category: "cat-1", updatedAt: now - 3 * DAY }),
      session({ path: "c", title: "Fora", category: null }),
    ],
    categories,
    { kind: "category", id: "cat-1" },
    "",
  );
  assert.deepEqual(labels(sections), ["Hoje", "Últimos 7 dias"]);
  assert.deepEqual(titles(sections), ["Hoje", "Semana"]);
});

test("busca atravessa o filtro e encontra por título, pasta ou categoria", () => {
  const categories = [category("cat-1", "Infra")];
  const sessions = [
    session({ path: "a", title: "Deploy do cache", category: null }),
    session({ path: "b", title: "Outra coisa", cwd: "C:/infra/repo" }),
    session({ path: "c", title: "Sem nada", category: "cat-1" }),
  ];
  const filter = { kind: "pinned" as const };

  assert.deepEqual(titles(historySections(sessions, categories, filter, "deploy")), [
    "Deploy do cache",
  ]);
  // "infra" está na pasta de uma e no nome da categoria de outra.
  assert.deepEqual(titles(historySections(sessions, categories, filter, "infra")), [
    "Outra coisa",
    "Sem nada",
  ]);
  assert.deepEqual(historySections(sessions, categories, filter, "inexistente"), []);
});

test("busca devolve uma única seção, mais recentes primeiro", () => {
  const sections = historySections(
    [
      session({ path: "a", title: "alvo velho", updatedAt: now - 5 * DAY }),
      session({ path: "b", title: "alvo novo", updatedAt: now - DAY }),
    ],
    [],
    FILTER_ALL,
    "alvo",
  );
  assert.equal(sections.length, 1);
  assert.deepEqual(titles(sections), ["alvo novo", "alvo velho"]);
});

test("contagem por categoria ignora vínculo com categoria removida", () => {
  const categories = [category("cat-1", "A"), category("cat-2", "B")];
  const counts = categoryCounts(
    [
      session({ path: "a", category: "cat-1" }),
      session({ path: "b", category: "cat-1" }),
      session({ path: "c", category: "cat-2" }),
      session({ path: "d", category: "cat-sumiu" }),
      session({ path: "e", category: null }),
    ],
    categories,
  );
  assert.deepEqual(counts, { "cat-1": 2, "cat-2": 1 });
});

test("períodos ignoram conversas sem data e ordenam por recência", () => {
  const sections = dateSections([
    session({ path: "a", title: "sem data", updatedAt: 0 }),
    session({ path: "b", title: "hoje cedo", updatedAt: now - 3 * 3600_000 }),
    session({ path: "c", title: "hoje tarde", updatedAt: now - 60_000 }),
  ]);
  assert.deepEqual(labels(sections), ["Hoje", "Mais antigas"]);
  assert.deepEqual(titles(sections), ["hoje tarde", "hoje cedo", "sem data"]);
});

test("identidade do filtro não depende do objeto", () => {
  assert.equal(filterKey({ kind: "category", id: "x" }), "category:x");
  assert.equal(sameFilter({ kind: "category", id: "x" }, { kind: "category", id: "x" }), true);
  assert.equal(sameFilter(FILTER_ALL, FILTER_PINNED), false);
});
