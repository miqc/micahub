import assert from "node:assert/strict";
import { test } from "node:test";

import {
  currentTask,
  hasTasks,
  isAbandoned,
  NO_PLAN_TRACKING,
  planIsStale,
  planSignature,
  shouldShowTodoBar,
  todoProgress,
  trackPlan,
  trackTurnEnded,
  visiblePhases,
} from "../src/lib/todos.ts";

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
    tasks: [
      { content: "Rodar o build", status: "pending" },
      { content: "Publicar", status: "pending" },
    ],
  },
];

test("sem fases não há plano para acompanhar", () => {
  assert.equal(hasTasks([]), false);
  assert.deepEqual(visiblePhases([]), []);
  assert.equal(todoProgress([]).total, 0);
});

test("fase vazia não faz a barra aparecer", () => {
  const empty = [
    { name: "Preparação", tasks: [] },
    { name: "Execução", tasks: [] },
  ];
  // É exatamente este caso que antes deixava a barra fixa visível com 0/0.
  assert.equal(hasTasks(empty), false);
  assert.deepEqual(visiblePhases(empty), []);
  assert.equal(todoProgress(visiblePhases(empty)).percent, 0);
});

test("fase vazia é ignorada quando há tarefas em outra fase", () => {
  const mixed = [{ name: "Vazia", tasks: [] }, ...phases];
  assert.equal(hasTasks(mixed), true);
  assert.deepEqual(
    visiblePhases(mixed).map((phase) => phase.name),
    ["Preparação", "Execução"],
  );
  assert.equal(todoProgress(visiblePhases(mixed)).total, 4);
});

test("progresso e tarefa atual vêm do status do OMP", () => {
  const stats = todoProgress(phases);
  assert.equal(stats.done, 1);
  assert.equal(stats.running, 1);
  assert.equal(stats.total, 4);
  assert.equal(stats.percent, 25);
  assert.equal(currentTask(phases)?.content, "Escrever o teste");
});

test("plano só com tarefas pendentes não tem tarefa atual", () => {
  const pending = [
    { name: "Fila", tasks: [{ content: "Esperar", status: "pending" }] },
  ];
  assert.equal(currentTask(pending), null);
  assert.equal(todoProgress(pending).percent, 0);
  assert.equal(todoProgress(pending).total, 1);
});

test("interrompido: a barra fixada desaparece mesmo com plano em andamento", () => {
  // Plano real depois de uma interrupção: tarefa fica `in_progress` no estado
  // do OMP, mas o turno não está mais executando.
  assert.equal(shouldShowTodoBar(phases, false, false), false);
  assert.equal(shouldShowTodoBar(phases, true, false), true);
});

test("barra exige tarefas, não apenas fases", () => {
  assert.equal(shouldShowTodoBar([], true, false), false);
  assert.equal(
    shouldShowTodoBar([{ name: "Vazia", tasks: [] }], true, false),
    false,
  );
});

test("plano concluído só some quando dispensado", () => {
  const done = [
    { name: "Fim", tasks: [{ content: "Publicar", status: "completed" }] },
  ];
  assert.equal(shouldShowTodoBar(done, true, false), true);
  assert.equal(shouldShowTodoBar(done, true, true), false);
  // Novo plano com tarefa em aberto ignora o descarte anterior.
  assert.equal(shouldShowTodoBar(phases, true, true), true);
});

test("interrupção deixa o plano pendente e o mesmo plano não volta a valer", () => {
  const tracking = trackTurnEnded(NO_PLAN_TRACKING, phases, true);
  assert.equal(planIsStale(tracking), true);

  // Estado relido pelo OMP ainda é o mesmo plano: continua pendente.
  const same = trackPlan(tracking, phases);
  assert.equal(planIsStale(same), true);
  // Mesmo conteúdo, status diferentes também é o mesmo plano interrompido?
  // Não: mudou o status, o agente mexeu nele.
  const moved = trackPlan(tracking, [
    { ...phases[0], tasks: phases[0].tasks.map((t) => ({ ...t, status: "completed" })) },
    phases[1],
  ]);
  assert.equal(planIsStale(moved), false);
});

test("TODO novo publicado depois da interrupção substitui o antigo", () => {
  const tracking = trackTurnEnded(NO_PLAN_TRACKING, phases, true);
  const fresh = [
    { name: "Novo plano", tasks: [{ content: "Outra tarefa", status: "in_progress" }] },
  ];
  assert.equal(planIsStale(trackPlan(tracking, fresh)), false);
});

test("turno concluído normalmente não invalida o plano", () => {
  assert.equal(planIsStale(trackTurnEnded(NO_PLAN_TRACKING, phases, false)), false);
});

test("interrupção sem plano não cria pendência", () => {
  const tracking = trackTurnEnded(NO_PLAN_TRACKING, [], true);
  assert.equal(tracking.staleSignature, null);
  assert.equal(planIsStale(tracking), false);
});

test("assinatura distingue fases, tarefas e status", () => {
  assert.notEqual(planSignature(phases), planSignature(phases.slice(0, 1)));
  const changed = [{ ...phases[0], tasks: phases[0].tasks.map((t, i) => i === 0 ? { ...t, status: "pending" } : t) }, phases[1]];
  assert.notEqual(planSignature(phases), planSignature(changed));
  // Fase vazia não entra na assinatura.
  assert.equal(planSignature(phases), planSignature([{ name: "Vazia", tasks: [] }, ...phases]));
});

test("tarefa abandonada não conta como aberta nem mantém a barra", () => {
  const abandoned = [
    { name: "Antigo", tasks: [
      { content: "Interrompida", status: "abandoned" },
      { content: "Também largada", status: "dropped" },
    ]},
  ];
  // Plano só com abandonadas: nada a acompanhar.
  assert.equal(hasTasks(abandoned), false);
  assert.deepEqual(visiblePhases(abandoned), []);
  assert.equal(shouldShowTodoBar(abandoned, true, false), false);

  // Misturado: as abandonadas ficam fora do progresso.
  const mixed = [
    { name: "Antigo", tasks: [{ content: "Largada", status: "abandoned" }] },
    { name: "Novo", tasks: [
      { content: "Nova etapa", status: "in_progress" },
      { content: "Etapa futura", status: "pending" },
    ]},
  ];
  const stats = todoProgress(visiblePhases(mixed));
  assert.equal(stats.total, 2);
  assert.equal(stats.running, 1);
  assert.equal(stats.done, 0);
  assert.equal(shouldShowTodoBar(mixed, true, false), true);
  assert.equal(isAbandoned({ content: "x", status: "abandoned" }), true);
  assert.equal(isAbandoned({ content: "x", status: "pending" }), false);
});
