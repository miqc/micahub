/**
 * Largura da barra lateral do histórico.
 *
 * O usuário arrasta a borda; o valor fica entre um mínimo legível e um teto
 * que ainda deixa a conversa útil. A chave de armazenamento é a mesma em
 * qualquer sessão, então a escolha sobrevive a reinícios.
 */
export const SIDEBAR_DEFAULT = 264;
export const SIDEBAR_MIN = 208;
export const SIDEBAR_MAX = 460;
/** Espaço que a conversa (e o painel de preview) precisa manter livre. */
const CHAT_RESERVE = 520;
export const SIDEBAR_KEY = "micahub.sidebar.width";

/** Largura máxima para a janela atual: nunca come a conversa. */
export function maxSidebarWidth(viewport: number) {
  if (!Number.isFinite(viewport) || viewport <= 0) return SIDEBAR_MAX;
  return Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, Math.round(viewport - CHAT_RESERVE)));
}

/** Largura válida dentro dos limites do produto e da janela. */
export function clampSidebarWidth(width: number, viewport: number) {
  if (!Number.isFinite(width)) return SIDEBAR_DEFAULT;
  const max = maxSidebarWidth(viewport);
  return Math.min(max, Math.max(SIDEBAR_MIN, Math.round(width)));
}

/** Lê a largura guardada; valor inválido ou ausente cai no padrão. */
export function readSidebarWidth(raw: string | null): number {
  if (!raw) return SIDEBAR_DEFAULT;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return SIDEBAR_DEFAULT;
  return Math.round(parsed);
}
