import assert from "node:assert/strict";
import { test } from "node:test";

import { runningActivity, traceEntries } from "../src/lib/activity.ts";
import {
  blockDuration,
  classifyTool,
  toolStatus,
} from "../src/lib/activity-blocks.ts";
import type { ActivityEntry } from "../src/types.ts";

/**
 * A linha de atividades e o status acima do campo de digitação usam os mesmos
 * dados que chegam do OMP: nome, argumentos e resultado de cada ferramenta.
 * Nada é inventado — o resumo agrupa o que aconteceu de fato.
 */
function tool(
  id: string,
  name: string,
  category: ActivityEntry["category"],
  extra: Partial<ActivityEntry> = {},
): ActivityEntry {
  return {
    id,
    kind: "tool",
    name,
    category,
    label: name,
    status: "done",
    startedAt: 1,
    endedAt: 2,
    ...extra,
  };
}

test("plano de tarefas não vira bloco de ferramenta", () => {
  const entries = [tool("1", "todo", "other"), tool("2", "bash", "shell")];
  assert.deepEqual(
    traceEntries(entries).map((entry) => entry.name),
    ["bash"],
  );
});

test("status só mostra operação em execução, não a última concluída", () => {
  const done = tool("1", "bash", "shell", { status: "done" });
  const running = tool("2", "read", "read", {
    status: "running",
    endedAt: undefined,
    statusText: "Lendo foto.png",
  });
  // Entre ferramentas não há operação em execução: o status volta à fase.
  assert.equal(runningActivity([done]), null);
  assert.equal(runningActivity([done, running])?.statusText, "Lendo foto.png");
});

test("status usa a intenção declarada pela ferramenta", () => {
  const args = { path: "img.png?q=nav position", i: "Asking vision about nav position" };
  assert.equal(
    toolStatus("read", args, classifyTool("read", args)),
    "Asking vision about nav position",
  );
});

test("leitura de imagem com pergunta vira consulta de visão", () => {
  const args = { path: ".probe/nav-left.png?q=onde está a barra" };
  assert.equal(
    toolStatus("read", args, classifyTool("read", args)),
    "Consultando visão sobre nav-left.png",
  );
});

test("sem intenção o status é derivado do alvo", () => {
  const args = { path: "src/App.tsx" };
  assert.equal(
    toolStatus("edit", args, classifyTool("edit", args)),
    "Editando src/App.tsx",
  );
  assert.equal(
    toolStatus("bash", { command: "npm run build" }, classifyTool("bash", { command: "npm run build" })),
    "Executando comando",
  );
  assert.equal(
    toolStatus("todo", {}, classifyTool("todo", {})),
    "Atualizando plano",
  );
});

test("duração medida pelo OMP tem prioridade sobre o intervalo dos eventos", () => {
  const entry = {
    startedAt: 1_000,
    endedAt: 12_400,
    durationMs: 146.9,
  };
  assert.equal(blockDuration(entry), "147ms");
  // Sem medida do OMP, vale o intervalo observado.
  assert.equal(blockDuration({ startedAt: 1_000, endedAt: 3_000 }), "2.0s");
  // Operação em execução não tem duração.
  assert.equal(blockDuration({ startedAt: 1_000 }), null);
});
