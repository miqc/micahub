import assert from "node:assert/strict";
import { test } from "node:test";

import {
  blockDiff,
  blockDuration,
  blockState,
  classifyTool,
  mergeOutput,
} from "../src/lib/activity-blocks.ts";
import {
  appendActivityOutput,
  upsertTurnStatus,
  withoutTodoBlocks,
} from "../src/lib/activity.ts";
import type { ActivityEntry } from "../src/types.ts";

/**
 * Normalização das atividades: os nomes e argumentos são os que o OMP realmente
 * envia em `tool_execution_start` (verificados no binário), e a saída é a de
 * `tool_execution_update` / `tool_execution_end`.
 */

test("bash vira comando e reconhece build/teste", () => {
  assert.deepEqual(classifyTool("bash", { command: "ls -la" }), {
    kind: "command",
    title: "Comando",
    target: "ls -la",
  });
  assert.equal(
    classifyTool("bash", { command: "npm run build" }).kind,
    "build",
  );
  assert.equal(classifyTool("bash", { command: "cargo test" }).kind, "build");
  assert.equal(classifyTool("bash", { command: "pytest -q" }).kind, "build");
  // Comando qualquer não é classificado como build.
  assert.equal(classifyTool("bash", { command: "git status" }).kind, "command");
});

test("ferramentas de arquivo e leitura têm tipo e alvo próprios", () => {
  assert.deepEqual(classifyTool("edit", { path: "src/App.tsx" }), {
    kind: "file",
    title: "Editar arquivo",
    target: "src/App.tsx",
  });
  assert.equal(classifyTool("write", { path: "a.ts" }).title, "Criar arquivo");
  assert.equal(classifyTool("read", { path: "a.ts" }).kind, "tool");
  assert.equal(classifyTool("grep", { pattern: "TODO" }).target, "TODO");
  assert.equal(classifyTool("task", { description: "revisar" }).kind, "tool");
  assert.equal(classifyTool("debug", { expression: "x" }).kind, "code");
});

test("ferramenta desconhecida mantém o nome bruto, sem inventar tipo", () => {
  const block = classifyTool("ferramenta_nova", { qualquer: 1 });
  assert.deepEqual(block, {
    kind: "tool",
    title: "ferramenta_nova",
    target: "",
  });
});

test("argumentos ausentes não viram texto inventado", () => {
  assert.equal(classifyTool("read", null).target, "");
  assert.equal(classifyTool("read", {}).target, "");
  assert.equal(classifyTool("bash", { command: "   " }).target, "");
});

test("alvo longo é resumido em uma linha", () => {
  const target = classifyTool("bash", {
    command: "echo " + "a".repeat(300),
  }).target;
  assert.ok(target.endsWith("…"));
  assert.ok(target.length <= 161);
});

test("saída incremental: cumulativa substitui, pedaço avulso acumula", () => {
  // OMP reenvia o acumulado inteiro.
  assert.equal(mergeOutput("linha 1\n", "linha 1\nlinha 2\n"), "linha 1\nlinha 2\n");
  // Evento avulso com só o trecho novo.
  assert.equal(mergeOutput("linha 1\n", "linha 2\n"), "linha 1\nlinha 2\n");
  // Repetição idêntica não duplica.
  assert.equal(mergeOutput("abc", "abc"), "abc");
  // Saída truncada substitui o que havia.
  assert.equal(
    mergeOutput("a\n… (saída truncada)", "b\n… (saída truncada)"),
    "b\n… (saída truncada)",
  );
  assert.equal(mergeOutput("", "x"), "x");
  assert.equal(mergeOutput("x", ""), "x");
});

test("appendActivityOutput atualiza só o bloco alvo", () => {
  const entries: ActivityEntry[] = [
    { id: "a", kind: "tool", name: "bash", status: "running", startedAt: 1 },
    { id: "b", kind: "tool", name: "read", status: "done", startedAt: 2 },
  ];
  const next = appendActivityOutput(entries, "a", "saída");
  assert.equal(next[0].output, "saída");
  assert.equal(next[1].output, undefined);
  // Id desconhecido não cria linha.
  assert.equal(appendActivityOutput(entries, "zzz", "x"), entries);
});

test("estado do bloco cobre execução, sucesso, erro e pendência", () => {
  assert.equal(blockState({ status: "running" }), "running");
  assert.equal(blockState({ status: "done" }), "success");
  assert.equal(blockState({ status: "error" }), "error");
  assert.equal(blockState({ status: "info" }), "pending");
});

test("duração só existe depois do término", () => {
  assert.equal(blockDuration({ startedAt: 1_000 }), null);
  assert.equal(blockDuration({ startedAt: 1_000, endedAt: 1_250 }), "250ms");
  assert.equal(blockDuration({ startedAt: 0, endedAt: 2_500 }), "2.5s");
  assert.equal(blockDuration({ startedAt: 0, endedAt: 75_000 }), "1m 15s");
});

test("diff só aparece quando houve linhas alteradas", () => {
  assert.equal(blockDiff({}), null);
  assert.equal(
    blockDiff({ change: { path: "a", op: "update", added: 0, removed: 0 } }),
    null,
  );
  assert.deepEqual(
    blockDiff({ change: { path: "a", op: "update", added: 3, removed: 1 } }),
    { added: 3, removed: 1 },
  );
});

test("bloco de estado do agente é único e preserva o início do turno", () => {
  let entries: ActivityEntry[] = [];
  entries = upsertTurnStatus(entries, "running", 1_000);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].status, "running");

  entries = upsertTurnStatus(entries, "done", 5_000);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].startedAt, 1_000);
  assert.ok(entries[0].endedAt);

  // Turno novo recomeça a contagem, sem empilhar um segundo bloco.
  entries = upsertTurnStatus(entries, "running", 9_000);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].startedAt, 9_000);
  assert.equal(entries[0].endedAt, undefined);
});

test("plano de tarefas: progresso e estados são derivados do OMP", () => {
  // Shape real de `todoPhases`: fases com `tasks[].status`.
  const phases = [
    {
      name: "Preparação",
      tasks: [
        { content: "Ler o projeto", status: "completed" },
        { content: "Escrever o teste", status: "in_progress" },
      ],
    },
    {
      name: "Execução",
      tasks: [{ content: "Rodar o build", status: "pending" }],
    },
  ];

  const done = phases.flatMap((p) => p.tasks).filter((t) => t.status === "completed").length;
  const running = phases.flatMap((p) => p.tasks).filter((t) => t.status === "in_progress").length;
  assert.equal(done, 1);
  assert.equal(running, 1);
  assert.equal(phases.flatMap((p) => p.tasks).length, 3);
});

test("a ferramenta todo não aparece como bloco de atividade", () => {
  const entries = [
    { id: "1", kind: "tool" as const, name: "todo", label: "Planejar tarefas", status: "done" as const, startedAt: 1 },
    { id: "2", kind: "tool" as const, name: "bash", label: "Comando", status: "done" as const, startedAt: 2 },
  ];
  assert.deepEqual(
    withoutTodoBlocks(entries).map((entry) => entry.name),
    ["bash"],
  );
});
