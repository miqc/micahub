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
  sim.activity = patchActivity(sim.activity, "call-1", { output: "vite build" });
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
  assert.equal(answer.id, liveId);
  assert.equal(answer.sourceId, "msg-final");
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

test("arquivos do turno viram cartões na resposta", () => {
  let sim: Sim = { messages: [], activity: [], changes: [] };
  sim = startTurn(sim, "gere o atestado", 1_000);

  // `prompt_result` carrega os arquivos que o backend detectou no workspace —
  // inclusive os criados por comando de shell, sem ferramenta de escrita.
  sim.messages = settleTurn(sim.messages, {
    workedMs: 2_000,
    aborted: false,
    startedAt: 1_000,
    files: [
      {
        path: "C:/ws/atestado.pdf",
        rel: "atestado.pdf",
        op: "create",
        size: 1024,
      },
    ],
  });

  const answer = sim.messages[sim.messages.length - 1];
  assert.equal(answer.files?.length, 1);
  assert.equal(answer.files?.[0].rel, "atestado.pdf");
});

test("turno sem arquivos não apaga os cartões já registrados", () => {
  let sim: Sim = { messages: [], activity: [], changes: [] };
  sim = startTurn(sim, "gere o atestado", 1_000);
  const file = {
    path: "C:/ws/atestado.pdf",
    rel: "atestado.pdf",
    op: "create",
    size: 10,
  };
  sim.messages = settleTurn(sim.messages, { files: [file], startedAt: 1_000 });
  // Uma releitura do turno (sem arquivos) preserva o que já foi registrado.
  sim.messages = settleTurn(sim.messages, { workedMs: 5_000, startedAt: 1_000 });
  assert.equal(sim.messages[sim.messages.length - 1].files?.length, 1);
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

  // Ids de render são os das bolhas ao vivo; o id do OMP fica em `sourceId`.
  assert.deepEqual(
    sim.messages.map((message) => message.sourceId ?? message.id),
    ["user-1000", "m-1", "user-2000", "m-2"],
  );
  assert.equal(sim.messages[1].workedMs, 500);
  assert.equal(sim.messages[3].workedMs, 400);
});

test("atividades do turno ficam na mensagem depois de concluída", () => {
  let sim: Sim = { messages: [], activity: [], changes: [] };
  sim = startTurn(sim, "rode o build", 1_000);
  sim = toolStart(sim, "call-1", 1_200);
  sim.activity = patchActivity(sim.activity, "call-1", {
    status: "done",
    endedAt: 1_900,
  });

  const liveId = sim.messages[1].id;
  sim.messages = finalizeLive(
    sim.messages,
    liveId,
    {
      messageId: "m-1",
      text: "pronto",
      thinking: "vou rodar",
      toolCalls: [],
      stopReason: "stop",
      usage: null,
    },
    "modelo-mock",
    2_000,
  );

  // O turno fecha com o retrato das atividades; a interface deixa de precisar
  // do estado ao vivo para mostrar os blocos.
  const turnActivity = toolsSince(sim.activity, 1_000);
  assert.equal(turnActivity.length, 1);

  sim.messages = settleTurn(sim.messages, {
    workedMs: 1_000,
    startedAt: 1_000,
    activity: turnActivity,
  });

  const answer = sim.messages[1];
  assert.equal(answer.streaming, false);
  assert.equal(answer.turnActivity?.length, 1);
  assert.equal(answer.turnActivity?.[0].status, "done");
  assert.equal(answer.turnActivity?.[0].label, "Executar comando");
});

test("turno sem ferramentas não carrega lista vazia", () => {
  let sim: Sim = { messages: [], activity: [], changes: [] };
  sim = startTurn(sim, "só conversa", 1_000);
  sim.messages = finalizeLive(
    sim.messages,
    sim.messages[1].id,
    {
      messageId: "m-2",
      text: "ok",
      thinking: "",
      toolCalls: [],
      stopReason: "stop",
      usage: null,
    },
    "modelo-mock",
    1_500,
  );
  sim.messages = settleTurn(sim.messages, {
    workedMs: 500,
    startedAt: 1_000,
    activity: toolsSince(sim.activity, 1_000),
  });
  assert.equal(sim.messages[1].turnActivity, undefined);
});

test("mensagem finalizada mantém a posição na conversa", () => {
  // O OMP fecha a mensagem e só depois vêm as ferramentas; se a bolha fosse
  // movida para o fim, a ordem cronológica se perderia.
  let messages: ChatMessage[] = [
    { id: "u1", role: "user", text: "oi", at: 1 },
    { ...createLiveMessage("live-1", "modelo", 2) },
    { id: "a-depois", role: "assistant", text: "chegou antes", streaming: false, at: 3 },
  ];
  messages = finalizeLive(
    messages,
    "live-1",
    {
      messageId: "m-1",
      text: "primeira",
      thinking: "",
      toolCalls: [],
      stopReason: "stop",
      usage: null,
    },
    "modelo",
    4,
  );
  assert.deepEqual(
    messages.map((message) => message.id),
    ["u1", "live-1", "a-depois"],
  );
  assert.equal(messages[1].text, "primeira");
});

test("blocos ficam ancorados na mensagem em que começaram", () => {
  const entry = {
    id: "call-1",
    kind: "tool" as const,
    name: "bash",
    label: "Comando",
    block: "command" as const,
    target: "ls",
    status: "done" as const,
    startedAt: 1_000,
    endedAt: 1_500,
    afterMessageId: "live-1",
  };
  let messages: ChatMessage[] = [
    { id: "u1", role: "user", text: "oi", at: 1_000 },
    { ...createLiveMessage("live-1", "modelo", 1_100) },
    { id: "final", role: "assistant", text: "pronto", streaming: false, at: 1_200 },
  ];
  messages = settleTurn(messages, {
    workedMs: 500,
    startedAt: 1_000,
    activity: [entry],
  });

  // O turno guarda as atividades na última resposta, mas cada uma mantém a
  // âncora da mensagem em que começou — é o que a interface usa para exibir
  // cada bloco logo depois da mensagem certa.
  const stored = messages[2].turnActivity;
  assert.equal(stored?.length, 1);
  assert.equal(stored?.[0].afterMessageId, "live-1");
  // A resposta final continua sendo a última coisa da conversa.
  assert.equal(messages[messages.length - 1].text, "pronto");
});
