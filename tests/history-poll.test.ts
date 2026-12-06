import assert from "node:assert/strict";
import { test } from "node:test";

import { pollHistory } from "../src/lib/history.ts";
import type { SessionSummary } from "../src/types.ts";

/**
 * A conversa recém-enviada precisa entrar no histórico antes de o turno
 * terminar. O arquivo da sessão só existe depois que o OMP aceita o turno, por
 * isso a lista é relida em tentativas curtas — e precisa parar assim que a
 * conversa aparece, sem ficar lendo o disco para sempre.
 */
const summary = (path: string): SessionSummary => ({
  id: path,
  path,
  title: "nova",
  cwd: null,
  updatedAt: 1,
});

/** Executa as tarefas agendadas em ordem, como os timers do navegador. */
function scheduler() {
  const queue: (() => void)[] = [];
  const delays: number[] = [];
  return {
    delays,
    schedule: (run: () => void, delay: number) => {
      delays.push(delay);
      queue.push(run);
    },
    /** Deixa as promessas assentarem e executa o que foi agendado. */
    async drain() {
      for (let tick = 0; tick < 50; tick += 1) {
        await new Promise((resolve) => setImmediate(resolve));
        queue.shift()?.();
      }
    },
  };
}

test("para assim que a conversa aparece na lista", async () => {
  const calls: string[] = [];
  const timer = scheduler();
  let attempt = 0;
  pollHistory(
    async () => {
      calls.push("load");
      attempt += 1;
      return attempt < 3 ? [] : [summary("C:/ws/nova.jsonl")];
    },
    (list) => list.some((item) => item.path === "C:/ws/nova.jsonl"),
    timer.schedule,
  );
  await timer.drain();
  assert.equal(calls.length, 3);
  // Duas esperas até a terceira leitura encontrar a conversa.
  assert.deepEqual(timer.delays, [600, 1200]);
});

test("sem a conversa na lista, tenta até o fim e para", async () => {
  const timer = scheduler();
  let loads = 0;
  pollHistory(
    async () => {
      loads += 1;
      return [];
    },
    () => false,
    timer.schedule,
    [10, 20, 30],
  );
  await timer.drain();
  // Uma leitura imediata + uma por intervalo, e nada além.
  assert.equal(loads, 3);
  assert.deepEqual(timer.delays, [20, 30]);
});

test("falha de leitura não interrompe as tentativas", async () => {
  const timer = scheduler();
  let loads = 0;
  pollHistory(
    async () => {
      loads += 1;
      return loads === 1 ? null : [summary("a.jsonl")];
    },
    (list) => list.length > 0,
    timer.schedule,
    [10, 20],
  );
  await timer.drain();
  assert.equal(loads, 2);
});

test("conversa já listada não agenda nada", async () => {
  const timer = scheduler();
  pollHistory(
    async () => [summary("a.jsonl")],
    () => true,
    timer.schedule,
  );
  await timer.drain();
  assert.deepEqual(timer.delays, []);
});
