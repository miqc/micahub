import type { ActivityEntry, ToolCategory } from "../types";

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

/** Ferramentas iniciadas a partir de um instante (as do turno corrente). */
export function toolsSince(
  entries: ActivityEntry[],
  since: number,
): ActivityEntry[] {
  return entries.filter((entry) => entry.kind === "tool" && entry.startedAt >= since);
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
