import type { TodoPhase, TodoTask } from "../types";

/**
 * Tarefa abandonada: o agente desistiu dela (o OMP chama de `abandoned`).
 *
 * Não conta como aberta nem como concluída — é histórico, e por isso não
 * entra no progresso nem mantém a barra viva.
 */
export function isAbandoned(task: TodoTask): boolean {
  return task.status === "abandoned" || task.status === "dropped";
}

/** Tarefas que ainda representam trabalho (não abandonadas). */
function actionable(phases: TodoPhase[]): TodoTask[] {
  return phases.flatMap((phase) => phase.tasks).filter((task) => !isAbandoned(task));
}

/** Fases que têm pelo menos uma tarefa (fase vazia não é plano). */
export function visiblePhases(phases: TodoPhase[]): TodoPhase[] {
  return phases.filter((phase) => phase.tasks.some((task) => !isAbandoned(task)));
}

/** Existe plano para acompanhar? Fase vazia e plano todo abandonado não contam. */
export function hasTasks(phases: TodoPhase[]): boolean {
  return actionable(phases).length > 0;
}

/** Contagem e progresso do plano inteiro. */
export function todoProgress(phases: TodoPhase[]) {
  let done = 0;
  let total = 0;
  let running = 0;
  for (const task of actionable(phases)) {
    total += 1;
    if (task.status === "completed") done += 1;
    else if (task.status === "in_progress") running += 1;
  }
  return {
    done,
    total,
    running,
    percent: total === 0 ? 0 : (done / total) * 100,
  };
}

/** Tarefa em execução, se houver. */
export function currentTask(phases: TodoPhase[]): TodoTask | null {
  for (const phase of phases) {
    for (const task of phase.tasks) {
      if (task.status === "in_progress") return task;
    }
  }
  return null;
}

/**
 * A barra fixada acima do composer só existe enquanto o agente executa.
 *
 * Interrompido (ou turno encerrado) não há mais nada em andamento: o plano
 * para de ser acompanhado e a barra sai da frente do campo de digitação. O
 * histórico continua na lateral de Atividade.
 */
export function shouldShowTodoBar(
  phases: TodoPhase[],
  running: boolean,
  dismissed: boolean,
): boolean {
  if (!running || !hasTasks(phases)) return false;
  const stats = todoProgress(visiblePhases(phases));
  return !(dismissed && stats.done === stats.total);
}

/**
 * Identidade do plano: fases, tarefas e status em ordem.
 *
 * Serve para saber se o agente publicou um plano diferente do anterior — o
 * mesmo plano não deve voltar a ser exibido como "em execução" depois de um
 * turno interrompido.
 */
export function planSignature(phases: TodoPhase[]): string {
  return visiblePhases(phases)
    .map(
      (phase) =>
        `${phase.name}\u0000${phase.tasks
          .map((task) => `${task.status}\u0000${task.content}`)
          .join("\u0001")}`,
    )
    .join("\u0002");
}

/** O plano atual é diferente do que ficou pendente na interrupção? */
export function planReplaced(
  staleSignature: string | null,
  phases: TodoPhase[],
): boolean {
  if (staleSignature === null) return true;
  return planSignature(phases) !== staleSignature;
}

/**
 * Rastreio do plano entre turnos.
 *
 * Guarda a assinatura do plano que sobrou de um turno interrompido. Enquanto
 * ela existir, esse plano não representa execução: só volta a valer quando o
 * agente publicar outro (assinatura diferente).
 */
export type PlanTracking = { staleSignature: string | null };

export const NO_PLAN_TRACKING: PlanTracking = { staleSignature: null };

/** Turno terminou: interrompido deixa o plano pendente. */
export function trackTurnEnded(
  tracking: PlanTracking,
  phases: TodoPhase[],
  aborted: boolean,
): PlanTracking {
  if (!aborted) return tracking;
  const signature = planSignature(phases);
  return { staleSignature: signature === "" ? null : signature };
}

/** Chegou estado novo do OMP: plano diferente libera o rastreio. */
export function trackPlan(
  tracking: PlanTracking,
  phases: TodoPhase[],
): PlanTracking {
  if (planReplaced(tracking.staleSignature, phases)) return NO_PLAN_TRACKING;
  return tracking;
}

/** O plano pendente ainda é o mesmo do turno interrompido? */
export function planIsStale(tracking: PlanTracking): boolean {
  return tracking.staleSignature !== null;
}
