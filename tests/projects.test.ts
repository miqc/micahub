import assert from "node:assert/strict";
import { test } from "node:test";

import { samePath } from "../src/lib/paths.ts";

/**
 * Regras de comparação de caminhos usadas para decidir a qual projeto uma
 * sessão pertence e se o diretório real do agente bate com o projeto ativo.
 * Mesma normalização do backend (`projects::normalize`).
 */
test("caminhos equivalentes são reconhecidos", () => {
  assert.equal(samePath("C:\\Work\\App", "c:/work/app"), true);
  assert.equal(samePath("C:\\Work\\App\\", "C:/Work/App"), true);
  assert.equal(samePath("\\\\?\\C:\\Work\\App", "c:/work/app"), true);
  assert.equal(samePath("/home/user/app/", "/home/user/app"), true);
});

test("caminhos diferentes não colidem", () => {
  assert.equal(samePath("C:/work/app", "C:/work/app2"), false);
  assert.equal(samePath("C:/work/app", "D:/work/app"), false);
  assert.equal(samePath("/home/user/app", "/home/user/App"), false);
  assert.equal(samePath(null, "C:/work/app"), false);
  assert.equal(samePath("", "C:/work/app"), false);
});

test("filtro de histórico por projeto separa as conversas", () => {
  const sessions = [
    { id: "1", path: "a", title: "A1", cwd: "C:\\proj\\alpha", updatedAt: 3 },
    { id: "2", path: "b", title: "B1", cwd: "C:/proj/beta", updatedAt: 2 },
    { id: "3", path: "c", title: "A2", cwd: "c:/PROJ/alpha/", updatedAt: 1 },
    { id: "4", path: "d", title: "sem cwd", cwd: null, updatedAt: 0 },
  ];

  const ofProject = (path: string) =>
    sessions.filter((item) => samePath(item.cwd, path)).map((item) => item.title);

  assert.deepEqual(ofProject("C:\\proj\\alpha"), ["A1", "A2"]);
  assert.deepEqual(ofProject("C:/proj/beta"), ["B1"]);
  assert.deepEqual(ofProject("C:/proj/gamma"), []);
});

test("divergência entre projeto ativo e cwd real é detectada", () => {
  const active = "C:\\proj\\alpha";
  assert.equal(samePath(active, "c:/proj/alpha"), true);
  assert.equal(samePath(active, "C:\\Users\\micael"), false);
  // Projeto ativo, mas o processo ainda está no diretório padrão do ambiente.
  assert.equal(samePath(active, "C:\\Users\\micael.leal"), false);
});
