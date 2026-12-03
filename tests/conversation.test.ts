import assert from "node:assert/strict";
import { test } from "node:test";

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
import {
  MAX_ACTIVITY,
  countStatus,
  patchActivity,
  toolsSince,
  upsertActivity,
} from "../src/lib/activity.ts";
import type { ActivityEntry, AssistantMessage, ChatMessage } from "../src/types.ts";

const final = (over: Partial<AssistantMessage> = {}): AssistantMessage => ({
  messageId: "m1",
  text: "pronto",
  thinking: "",
  toolCalls: [],
  stopReason: "stop",
  usage: null,
  ...over,
});

const live = (id = "live-1"): ChatMessage => createLiveMessage(id, "modelo", 1_000);

const activity = (over: Partial<ActivityEntry> = {}): ActivityEntry => ({
  id: "t1",
  kind: "tool",
  name: "bash",
  label: "Executar comando",
  category: "shell",
  detail: "npm run build",
  status: "running",
  startedAt: 1_000,
  ...over,
});

test("deltas acumulam texto e raciocínio na bolha ao vivo", () => {
  let messages = appendUserTurn(
    [],
    { id: "u1", role: "user", text: "oi", at: 900 },
    live(),
  );
  messages = applyDeltas(
    messages,
    "live-1",
    [
      { kind: "thinking", delta: "pensando" },
      { kind: "text", delta: "olá " },
      { kind: "text", delta: "mundo" },
    ],
    "modelo",
    1_100,
  );

  const message = messages[messages.length - 1];
  assert.equal(message.role, "assistant");
  assert.equal(message.text, "olá mundo");
  assert.equal(message.thinking, "pensando");
  assert.equal(message.streaming, true);
  assert.equal(messages.length, 2);
});

test("deltas criam a bolha ao vivo quando ela ainda não existe", () => {
  const messages = applyDeltas(
    [],
    "live-9",
    [{ kind: "text", delta: "x" }],
    "modelo",
    5,
  );
  assert.equal(messages.length, 1);
  assert.equal(messages[0].id, "live-9");
  assert.equal(messages[0].text, "x");
});

test("lote vazio não mexe na conversa", () => {
  const messages = [live()];
  assert.equal(applyDeltas(messages, "live-1", [], null, 0), messages);
});

test("mensagem final substitui a bolha ao vivo sem trocar a chave de render", () => {
  const messages = finalizeLive([live()], "live-1", final(), "modelo", 2_000);
  assert.equal(messages.length, 1);
  // O id de render continua o da bolha ao vivo: manter a chave evita remontar
  // o componente (e perder o estado do raciocínio aberto).
  assert.equal(messages[0].id, "live-1");
  assert.equal(messages[0].sourceId, "m1");
  assert.equal(messages[0].streaming, false);
  assert.equal(messages[0].text, "pronto");
});

test("mensagem final vazia remove a bolha ao vivo", () => {
  const messages = finalizeLive(
    [live()],
    "live-1",
    final({ text: "", thinking: "" }),
    "modelo",
    2_000,
  );
  assert.deepEqual(messages, []);
});

test("reemissão do mesmo messageId não duplica a resposta", () => {
  const first = finalizeLive([live()], "live-1", final(), "modelo", 2_000);
  const again = finalizeLive(
    first,
    null,
    final({ text: "pronto, de novo" }),
    "modelo",
    3_000,
  );
  assert.equal(again.length, 1);
  assert.equal(again[0].text, "pronto, de novo");
});

test("bolha vazia é descartada, bolha com texto permanece", () => {
  assert.deepEqual(dropEmptyLive([live("a")], "a"), []);
  const filled = [{ ...live("b"), text: "algo" }];
  assert.equal(dropEmptyLive(filled, "b").length, 1);
});

test("resumo do turno carimba a última resposta", () => {
  const messages = [
    { id: "u1", role: "user" as const, text: "oi", at: 1_000 },
    { ...live("live-1"), at: 1_100 },
  ];
  const settled = settleTurn(messages, {
    workedMs: 5_000,
    changes: [{ path: "a.ts", op: "update", added: 2, removed: 1 }],
    aborted: false,
    startedAt: 1_000,
  });
  assert.equal(settled[1].workedMs, 5_000);
  assert.equal(settled[1].fileChanges?.length, 1);
  assert.equal(settled[1].streaming, false);
});

test("resumo de turno antigo não carimba resposta de outro turno", () => {
  const old: ChatMessage = {
    id: "a0",
    role: "assistant",
    text: "resposta anterior",
    streaming: false,
    at: 100,
  };
  const settled = settleTurn([old], { workedMs: 9_000, startedAt: 5_000 });
  assert.equal(settled[0].workedMs, undefined);
});

test("interrupção encerra o streaming e descarta bolha vazia", () => {
  const messages: ChatMessage[] = [
    { id: "u1", role: "user", text: "oi", at: 1 },
    { ...live("vazia") },
    { ...live("parcial"), text: "metade" },
  ];
  const stopped = interruptStreaming(messages);
  assert.equal(stopped.length, 2);
  assert.equal(stopped[1].id, "parcial");
  assert.equal(stopped[1].streaming, false);
  assert.equal(stopped[1].aborted, true);
  assert.equal(stopped[1].text, "metade");
});

test("interrupção sem bolha ao vivo devolve a mesma lista", () => {
  const messages: ChatMessage[] = [
    { id: "u1", role: "user", text: "oi", at: 1 },
  ];
  assert.equal(interruptStreaming(messages), messages);
});

test("mudanças do mesmo arquivo são consolidadas", () => {
  const merged = mergeChanges([
    { path: "src\\a.ts", op: "update", added: 2, removed: 0 },
    { path: "src/a.ts", op: "update", added: 3, removed: 1 },
    { path: "b.ts", op: "create", added: 10, removed: 0 },
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].added, 5);
  assert.equal(merged[0].removed, 1);
  assert.equal(merged[1].op, "create");
});

test("atividade substitui a mesma ferramenta em vez de duplicar", () => {
  let entries = upsertActivity([], activity());
  entries = upsertActivity(entries, activity({ status: "running" }));
  assert.equal(entries.length, 1);

  entries = patchActivity(entries, "t1", { status: "done", endedAt: 2_000 });
  assert.equal(entries[0].status, "done");

  // Id desconhecido não cria linha.
  assert.equal(patchActivity(entries, "nada", { status: "error" }).length, 1);
});

test("atividade respeita o limite de memória", () => {
  let entries: ActivityEntry[] = [];
  for (let index = 0; index < MAX_ACTIVITY + 25; index += 1) {
    entries = upsertActivity(entries, activity({ id: `t${index}` }));
  }
  assert.equal(entries.length, MAX_ACTIVITY);
  assert.equal(entries[entries.length - 1].id, `t${MAX_ACTIVITY + 24}`);
});

test("ferramentas do turno filtram por início e tipo", () => {
  const entries = [
    activity({ id: "antes", startedAt: 10 }),
    activity({ id: "depois", startedAt: 110 }),
    { ...activity({ id: "log" }), kind: "log" as const, startedAt: 120 },
  ];
  const turn = toolsSince(entries, 100);
  assert.deepEqual(
    turn.map((entry) => entry.id),
    ["depois"],
  );
  assert.equal(countStatus(turn, "running"), 1);
  assert.equal(countStatus(turn, "done"), 0);
});
