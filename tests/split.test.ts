import assert from "node:assert/strict";
import { test } from "node:test";

import { historyMessages } from "../src/lib/conversation.ts";

const session = {
  id: "s1",
  path: "C:/sessions/a.jsonl",
  title: "Ajustar composer",
  cwd: "D:/proj",
  messages: [
    {
      id: "m1",
      role: "user",
      text: "ajuste o composer",
      thinking: "",
      provider: null,
      model: null,
      at: "2026-12-01T12:00:00.000Z",
    },
    {
      id: "m2",
      role: "assistant",
      text: "feito",
      thinking: "pensando",
      provider: "inferhub",
      model: "cb/deepseek-v4.1-flash-sg",
      at: "2026-12-01T12:00:05.000Z",
    },
  ],
};

test("conversa salva vira mensagens de leitura", () => {
  const messages = historyMessages(session.messages, () => "DeepSeek");
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, "user");
  assert.equal(messages[0].model, null);
  assert.equal(messages[0].streaming, false);
  assert.equal(messages[1].role, "assistant");
  assert.equal(messages[1].model, "DeepSeek");
  assert.equal(messages[1].thinking, "pensando");
  assert.equal(Date.parse("2026-12-01T12:00:00.000Z"), messages[0].at);
  // Ids distintos: o mesmo arquivo pode ser aberto duas vezes na tela.
  assert.notEqual(messages[0].id, messages[1].id);
});

test("sem resolvedor de modelo, o identificador cru serve", () => {
  const messages = historyMessages(session.messages);
  assert.equal(messages[1].model, "cb/deepseek-v4.1-flash-sg");
});

test("mensagem sem data cai no instante atual, sem quebrar", () => {
  const before = Date.now();
  const messages = historyMessages([
    {
      id: "m3",
      role: "assistant",
      text: "x",
      thinking: "",
      provider: null,
      model: null,
      at: null,
    },
  ]);
  assert.ok(messages[0].at >= before);
});
