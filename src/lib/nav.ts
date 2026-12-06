/**
 * Marcadores do navegador lateral da conversa.
 *
 * Uma conversa longa não pode gerar um marcador por mensagem: a coluna
 * cresceria sem limite. As mensagens mais recentes ficam individuais e as mais
 * antigas são agrupadas em segmentos contíguos — sempre acessíveis pelo
 * marcador do grupo, que lista o que há dentro dele.
 */

export type NavMessage = { id: string; text: string };
export type NavItem = { id: string; preview: string };

export type NavMarker =
  | ({ kind: "message" } & NavItem)
  | { kind: "group"; key: string; count: number; items: NavItem[] };

/** Marcadores individuais simultâneos. */
export const NAV_MAX_INDIVIDUAL = 20;
/** Segmentos para tudo o que fica antes deles. */
export const NAV_MAX_GROUPS = 6;

const PREVIEW_CHARS = 160;

/** Prévia de uma linha, sem quebras nem espaços repetidos. */
export function previewOf(text: string, limit = PREVIEW_CHARS): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= limit) return flat;
  return `${flat.slice(0, limit).trimEnd()}…`;
}

/**
 * Distribui as mensagens em marcadores. O total exibido nunca passa de
 * `maxIndividual + maxGroups`; nenhuma mensagem deixa de ser alcançável.
 */
export function buildNavMarkers(
  messages: NavMessage[],
  maxIndividual = NAV_MAX_INDIVIDUAL,
  maxGroups = NAV_MAX_GROUPS,
): NavMarker[] {
  const items: NavItem[] = messages.map((message) => ({
    id: message.id,
    preview: previewOf(message.text),
  }));

  const grouped = Math.max(0, items.length - maxIndividual);
  // Com menos de duas mensagens antigas não há o que agrupar: os marcadores
  // individuais já cobrem tudo e o limite de 20 + 6 continua respeitado.
  const groupCount = Math.min(maxGroups, Math.floor(grouped / 2));
  if (grouped === 0 || groupCount === 0) {
    return items.map((item) => ({ kind: "message" as const, ...item }));
  }

  // Segmentos de tamanho equilibrado (a diferença entre eles é de 1), da mais
  // antiga para a mais nova; o resto fica individual, do mais antigo ao mais
  // recente, para os marcadores recentes nunca serem agrupados.
  const base = Math.floor(grouped / groupCount);
  const extra = grouped % groupCount;
  const markers: NavMarker[] = [];
  let cursor = 0;
  for (let group = 0; group < groupCount; group += 1) {
    const size = base + (group < extra ? 1 : 0);
    const chunk = items.slice(cursor, cursor + size);
    cursor += size;
    markers.push({
      kind: "group",
      key: `group-${cursor}`,
      count: chunk.length,
      items: chunk,
    });
  }
  for (const item of items.slice(cursor)) {
    markers.push({ kind: "message", ...item });
  }
  return markers;
}
