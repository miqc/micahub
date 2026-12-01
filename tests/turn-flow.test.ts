import assert from "node:assert/strict";
import { test } from "node:test";

import { patchActivity, toolsSince, upsertActivity } from "../src/lib/activity.ts";
import {
  applyDeltas,
  appendUserTurn,
  createLiveMessage,
  dropEmptyLive,
  finalizeLive,
  interruptStreaming,
  mergeChanges,
  settleTurn,
} from "../src/lib/conversation.ts";
import type { ActivityEntry, ChatMessage } from "../src/types.ts";

/**
 * Simulação do ciclo de um turno, na mesma ordem em que o hook aplica os
 * eventos do OMP. Nenhum modelo, processo ou rede envolvidos: só os eventos
 * artificiais que o protocolo emitiria.
 */
type Sim = {
  messages: ChatMessage[];
  activity: ActivityEntry[];
  changes: { path: string; op: string; added: number; removed: number }[];
};

function startTurn(sim: Sim, text: string, at: number): Sim {
  const live = `live-${at}`;
  return {
    ...sim,
    messages: appendUserTurn(
      sim.messages,
      { id: `user-${at}`, role: "user", text, at },
      createLiveMessage(live, "modelo-mock", at),
    ),
    changes: [],
  };
}

function toolStart(sim: Sim, id: string, at: number): Sim {
  return {
    ...sim,
    activity: upsertActivity(sim.activity, {
      id,
      kind: "tool",
      name: "bash",
      label: "Executar comando",
      category: "shell",
      detail: "npm run build",
      status: "running",
      startedAt: at,
    }),
  };
}

test("turno completo: deltas, ferramenta, mensagem final e resumo", () => {
  let sim: Sim = { messages: [], activity: [], changes: [] };
  sim = startTurn(sim, "rode o build", 1_000);
  const liveId = sim.messages[1].id;

  // Streaming de raciocínio e texto.
  sim.messages = applyDeltas(
    sim.messages,
    liveId,
    [
      { kind: "thinking", delta: "vou rodar o build" },
      { kind: "text", delta: "Rodando…" },
    ],
    "modelo-mock",
    1_100,
  );

  // Ferramenta em execução, com atualização parcial.
  sim = toolStart(sim, "call-1", 1_200);
  sim.activity = patchActivity(sim.activity, "call-1", { preview: "vite build" });
  sim.activity = patchActivity(sim.activity, "call-1", {
    status: "done",
    endedAt: 2_200,
  });

  // A ferramenta alterou arquivos: o resumo do turno guarda as mudanças.
  sim.changes.push({ path: "dist/app.js", op: "create", added: 40, removed: 0 });

  // `message_end`: a bolha ao vivo vira a mensagem final.
  sim.messages = finalizeLive(
    sim.messages,
    liveId,
    {
      messageId: "msg-final",
      text: "Build concluído.",
      thinking: "vou rodar o build",
      toolCalls: [{ id: "call-1", name: "bash", arguments: {} }],
      stopReason: "stop",
      usage: { input: 100, output: 20, total: 120, cost: 0.001 },
    },
    "modelo-mock",
    2_500,
  );

  // `prompt_result`: fecha o turno.
  sim.messages = settleTurn(sim.messages, {
    workedMs: 1_500,
    changes: sim.changes as never,
    aborted: false,
    startedAt: 1_000,
  });

  assert.equal(sim.messages.length, 2);
  const answer = sim.messages[1];
  assert.equal(answer.id, "msg-final");
  assert.equal(answer.text, "Build concluído.");
  assert.equal(answer.streaming, false);
  assert.equal(answer.workedMs, 1_500);
  assert.equal(mergeChanges(answer.fileChanges ?? []).length, 1);

  // O turno começa no envio: é esse instante que a interface usa para recortar
  // as ferramentas do turno corrente.
  const turnTools = toolsSince(sim.activity, 1_000);
  assert.equal(turnTools.length, 1);
  assert.equal(turnTools[0].status, "done");
  assert.equal(turnTools[0].label, "Executar comando");
});

test("turno interrompido antes do primeiro token não deixa bolha fantasma", () => {
  let sim: Sim = { messages: [], activity: [], changes: [] };
  sim = startTurn(sim, "faça algo", 5_000);
  const liveId = sim.messages[1].id;

  // Abort do usuário: `prompt_result` com status aborted, sem `message_end`.
  sim.messages = dropEmptyLive(sim.messages, liveId);
  sim.messages = settleTurn(sim.messages, { aborted: true, startedAt: 5_000 });

  assert.equal(sim.messages.length, 1);
  assert.equal(sim.messages[0].role, "user");
});

test("processo encerrado no meio do turno encerra o streaming", () => {
  let sim: Sim = { messages: [], activity: [], changes: [] };
  sim = startTurn(sim, "tarefa longa", 9_000);
  sim.messages = applyDeltas(
    sim.messages,
    sim.messages[1].id,
    [{ kind: "text", delta: "começando" }],
    "modelo-mock",
    9_100,
  );

  // `exited` sem `prompt_result`.
  sim.messages = interruptStreaming(sim.messages);
  sim.messages = settleTurn(sim.messages, { aborted: true, startedAt: 9_000 });

  assert.equal(sim.messages.length, 2);
  assert.equal(sim.messages[1].streaming, false);
  assert.equal(sim.messages[1].aborted, true);
  assert.equal(sim.messages[1].text, "começando");
});

test("dois turnos seguidos não misturam resumo nem duplicam mensagens", () => {
  let sim: Sim = { messages: [], activity: [], changes: [] };
  sim = startTurn(sim, "primeiro", 1_000);
  sim.messages = finalizeLive(
    sim.messages,
    sim.messages[1].id,
    {
      messageId: "m-1",
      text: "um",
      thinking: "",
      toolCalls: [],
      stopReason: "stop",
      usage: null,
    },
    "modelo-mock",
    1_500,
  );
  sim.messages = settleTurn(sim.messages, { workedMs: 500, startedAt: 1_000 });

  sim = startTurn(sim, "segundo", 2_000);
  sim.messages = finalizeLive(
    sim.messages,
    sim.messages[3].id,
    {
      messageId: "m-2",
      text: "dois",
      thinking: "",
      toolCalls: [],
      stopReason: "stop",
      usage: null,
    },
    "modelo-mock",
    2_400,
  );
  sim.messages = settleTurn(sim.messages, { workedMs: 400, startedAt: 2_000 });

  assert.deepEqual(
    sim.messages.map((message) => message.id),
    ["user-1000", "m-1", "user-2000", "m-2"],
  );
  assert.equal(sim.messages[1].workedMs, 500);
  assert.equal(sim.messages[3].workedMs, 400);
});
