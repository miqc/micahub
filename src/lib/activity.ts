import type { ActivityEntry, ToolCategory } from "../types";
import { mergeOutput } from "./activity-blocks.ts";

/**
 * Lista de atividade do agente.
 *
 * Ferramentas e logs chegam por eventos independentes, fora de ordem e
 * repetidos: a lista é mantida por id, sem duplicar entradas, com limite de
 * memória e ordenada pelo início de cada execução.
 */

export const MAX_ACTIVITY = 200;

const CATEGORY_LABEL: Record<ToolCategory, string> = {
  read: "leitura",
  edit: "edição",
  shell: "terminal",
  search: "busca",
  network: "rede",
  agent: "subagente",
  other: "ferramenta",
};

export function categoryLabel(category: ToolCategory | undefined) {
  return category ? CATEGORY_LABEL[category] : "ferramenta";
}

function capped(entries: ActivityEntry[]): ActivityEntry[] {
  return entries.length > MAX_ACTIVITY
    ? entries.slice(entries.length - MAX_ACTIVITY)
    : entries;
}

/** Insere ou substitui a entrada de mesmo id (um retry não duplica a linha). */
export function upsertActivity(
  entries: ActivityEntry[],
  entry: ActivityEntry,
): ActivityEntry[] {
  const index = entries.findIndex((item) => item.id === entry.id);
  if (index === -1) return capped([...entries, entry]);
  const next = entries.slice();
  next[index] = { ...next[index], ...entry };
  return next;
}

/** Atualiza campos de uma execução já registrada. */
export function patchActivity(
  entries: ActivityEntry[],
  id: string,
  patch: Partial<ActivityEntry>,
): ActivityEntry[] {
  let changed = false;
  const next = entries.map((entry) => {
    if (entry.id !== id) return entry;
    changed = true;
    return { ...entry, ...patch };
  });
  return changed ? next : entries;
}

/** Acrescenta saída incremental ao bloco, mantendo a ordem cronológica. */
export function appendActivityOutput(
  entries: ActivityEntry[],
  id: string,
  chunk: string,
): ActivityEntry[] {
  if (!chunk) return entries;
  let changed = false;
  const next = entries.map((entry) => {
    if (entry.id !== id) return entry;
    changed = true;
    return { ...entry, output: mergeOutput(entry.output ?? "", chunk) };
  });
  return changed ? next : entries;
}

/**
 * Bloco de estado do agente. É único por sessão e atualizado no lugar: um
 * turno novo não cria uma pilha de "executando" no painel.
 */
export function upsertTurnStatus(
  entries: ActivityEntry[],
  status: ActivityEntry["status"],
  startedAt: number,
  endedAt?: number,
): ActivityEntry[] {
  const id = "turn-status";
  const previous = entries.find((entry) => entry.id === id);
  const entry: ActivityEntry = {
    id,
    kind: "status",
    name: "agent",
    label: "Agente",
    block: "status",
    status,
    // Um turno novo recomeça a contagem; atualizações preservam o início.
    startedAt:
      status === "running" ? startedAt : (previous?.startedAt ?? startedAt),
    endedAt: status === "running" ? undefined : (endedAt ?? Date.now()),
  };
  return upsertActivity(entries, entry);
}

/**
 * A ferramenta `todo` não vira bloco: o plano tem painel próprio na lateral.
 * Filtrar aqui evita que a chamada apareça duplicada.
 */
export function withoutTodoBlocks(entries: ActivityEntry[]): ActivityEntry[] {
  return entries.filter((entry) => entry.name !== "todo");
}

/** Ferramentas iniciadas a partir de um instante (as do turno corrente). */
export function toolsSince(
  entries: ActivityEntry[],
  since: number,
): ActivityEntry[] {
  return entries.filter((entry) => entry.kind === "tool" && entry.startedAt >= since);
}

/** Ferramentas que viram bloco na conversa (o plano tem painel próprio). */
export function traceEntries(entries: ActivityEntry[]): ActivityEntry[] {
  return entries.filter(
    (entry) => entry.kind === "tool" && entry.name !== "todo",
  );
}

/** Última operação ainda em execução (ou `null`). */
export function runningActivity(
  entries: ActivityEntry[],
): ActivityEntry | null {
  const trace = traceEntries(entries);
  for (let index = trace.length - 1; index >= 0; index -= 1) {
    if (trace[index].status === "running") return trace[index];
  }
  return null;
}

export function countStatus(
  entries: ActivityEntry[],
  status: ActivityEntry["status"],
): number {
  let total = 0;
  for (const entry of entries) {
    if (entry.status === status) total += 1;
  }
  return total;
}
