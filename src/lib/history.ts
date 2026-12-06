/**
 * Organização do histórico da barra lateral.
 *
 * O histórico de um projeto é uma lista só. Em vez de seções fixas por
 * categoria, o que existe é um filtro (todas / fixadas / uma categoria) e,
 * dentro dele, os períodos. Assim categorias não disputam espaço vertical com
 * as datas e uma categoria vazia não deixa um bloco morto na tela.
 */
import type { ChatCategory, SessionSummary } from "../types";

const DAY = 86_400_000;

export type HistoryFilter =
  | { kind: "all" }
  | { kind: "pinned" }
  | { kind: "category"; id: string };

export const FILTER_ALL: HistoryFilter = { kind: "all" };
export const FILTER_PINNED: HistoryFilter = { kind: "pinned" };

/** Identidade estável do filtro, para comparar sem depender do objeto. */
export function filterKey(filter: HistoryFilter): string {
  return filter.kind === "category" ? `category:${filter.id}` : filter.kind;
}

export function sameFilter(a: HistoryFilter, b: HistoryFilter): boolean {
  return filterKey(a) === filterKey(b);
}

export type HistorySection = {
  key: string;
  label: string;
  items: SessionSummary[];
  /** Seção das conversas fixadas: o cabeçalho ganha o ícone de alfinete. */
  pinned?: boolean;
};

/** Mais recentes primeiro; `updatedAt` ausente vai para o fim. */
export function byRecency(items: SessionSummary[]): SessionSummary[] {
  return [...items].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

/** Faixas de período, na ordem em que aparecem. */
export function dateSections(items: SessionSummary[]): HistorySection[] {
  const now = Date.now();
  const buckets: { label: string; items: SessionSummary[] }[] = [
    { label: "Hoje", items: [] },
    { label: "Ontem", items: [] },
    { label: "Últimos 7 dias", items: [] },
    { label: "Mais antigas", items: [] },
  ];

  for (const item of items) {
    const age = now - (item.updatedAt || 0);
    if (age < DAY) buckets[0].items.push(item);
    else if (age < 2 * DAY) buckets[1].items.push(item);
    else if (age < 7 * DAY) buckets[2].items.push(item);
    else buckets[3].items.push(item);
  }

  return buckets
    .filter((bucket) => bucket.items.length > 0)
    .map((bucket) => ({
      key: `date-${bucket.label}`,
      label: bucket.label,
      items: byRecency(bucket.items),
    }));
}

/** Quantas conversas cada categoria tem, para o contador das pastilhas. */
export function categoryCounts(
  sessions: SessionSummary[],
  categories: ChatCategory[],
): Record<string, number> {
  const known: Record<string, true> = {};
  for (const category of categories) known[category.id] = true;
  const counts: Record<string, number> = {};
  for (const item of sessions) {
    if (item.category && known[item.category]) {
      counts[item.category] = (counts[item.category] ?? 0) + 1;
    }
  }
  return counts;
}

/**
 * Seções exibidas para um filtro e uma busca.
 *
 * A busca atravessa o filtro: procurar por um título deve encontrá-lo mesmo
 * estando em outra categoria, senão o resultado depende do que estava
 * selecionado antes — e o usuário não tem como saber disso.
 */
export function historySections(
  sessions: SessionSummary[],
  categories: ChatCategory[],
  filter: HistoryFilter,
  query: string,
): HistorySection[] {
  const needle = query.trim().toLowerCase();
  if (needle) {
    const names: Record<string, string> = {};
    for (const category of categories) names[category.id] = category.name;
    const found = sessions.filter((item) => {
      const haystack = `${item.title} ${item.projectName ?? ""} ${
        item.cwd ?? ""
      } ${(item.category && names[item.category]) || ""}`.toLowerCase();
      return haystack.includes(needle);
    });
    return found.length === 0
      ? []
      : [{ key: "search", label: "Resultados", items: byRecency(found) }];
  }

  if (filter.kind === "pinned") {
    const pinned = byRecency(sessions.filter((item) => item.pinned));
    return pinned.length === 0
      ? []
      : [{ key: "pinned", label: "Fixadas", items: pinned, pinned: true }];
  }

  if (filter.kind === "category") {
    const id = filter.id;
    return dateSections(sessions.filter((item) => item.category === id));
  }

  const pinned = byRecency(sessions.filter((item) => item.pinned));
  const rest = sessions.filter((item) => !item.pinned);
  return [
    ...(pinned.length > 0
      ? [{ key: "pinned", label: "Fixadas", items: pinned, pinned: true }]
      : []),
    ...dateSections(rest),
  ];
}

/** Intervalos das tentativas de listar uma conversa recém-enviada. */
export const LISTING_DELAYS = [250, 600, 1_200, 2_000, 3_000];

/**
 * Relê o histórico até a conversa aparecer.
 *
 * O OMP cria o arquivo da sessão só quando aceita o primeiro turno, e é a
 * mensagem do usuário gravada nele que dá nome e posição à conversa na lista.
 * Uma leitura única chegaria antes disso; estas tentativas curtas cobrem a
 * latência sem esperar o turno terminar. Para quando a conversa aparece — e
 * para no fim da lista de intervalos, sem repetir indefinidamente.
 */
export function pollHistory(
  load: () => Promise<SessionSummary[] | null>,
  listed: (list: SessionSummary[]) => boolean,
  schedule: (run: () => void, delayMs: number) => void,
  delays: number[] = LISTING_DELAYS,
): void {
  const attempt = (index: number) => {
    void load().then((list) => {
      // Leitura falhou ou ainda não lista a conversa: tenta de novo até o fim
      // dos intervalos, sem repetir indefinidamente.
      if (list && listed(list)) return;
      if (index + 1 < delays.length) {
        schedule(() => attempt(index + 1), delays[index + 1]);
      }
    });
  };
  attempt(0);
}
