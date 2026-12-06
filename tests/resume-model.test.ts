import assert from "node:assert/strict";
import { test } from "node:test";

import { resumeModelFallback } from "../src/lib/models.ts";

const available = [
  { provider: "inferhub", id: "cb/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash" },
  { provider: "inferhub", id: "cb/deepseek-v4.1-pro", name: "DeepSeek V4.1 Pro" },
];

test("modelo gravado disponível não é substituído", () => {
  assert.equal(
    resumeModelFallback("inferhub/cb/deepseek-v4.1-pro", available, null),
    null,
  );
});

test("modelo que saiu do catálogo cai no modelo atual da sessão", () => {
  const fallback = resumeModelFallback("inferhub/glm-5.3-flash", available, {
    provider: "inferhub",
    id: "cb/deepseek-v4.1-pro",
  });
  assert.deepEqual(fallback, {
    ref: "inferhub/cb/deepseek-v4.1-pro",
    label: "DeepSeek V4.1 Pro",
  });
});

test("sem modelo atual conhecido usa o primeiro disponível", () => {
  assert.deepEqual(
    resumeModelFallback("inferhub/glm-5.3-flash", available, {
      provider: "inferhub",
      id: "sumiu",
    }),
    { ref: "inferhub/cb/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash" },
  );
});

test("sem catálogo não inventa modelo", () => {
  // O OMP decide sozinho: forçar um modelo desconhecido falharia igual.
  assert.equal(resumeModelFallback("inferhub/glm-5.3-flash", [], null), null);
  assert.equal(resumeModelFallback(null, available, null), null);
  assert.equal(resumeModelFallback("", available, null), null);
});

test("id sem provedor também conta como disponível", () => {
  assert.equal(
    resumeModelFallback("cb/deepseek-v4.1-flash", available, null),
    null,
  );
});
