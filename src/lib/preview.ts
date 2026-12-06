import type { PreviewState } from "../types";

/**
 * Um estado de preview pertence à conversa/projeto em foco?
 *
 * É a regra usada tanto pelo evento quanto pela resposta de um comando: sem
 * os identificadores, nenhum conteúdo é aceito; com eles, os três precisam
 * bater. Eventos de outro chat nunca atualizam este painel.
 */
export function previewMatches(
  state: Pick<PreviewState, "projectId" | "chatId">,
  projectId: string | null,
  chatId: string | null,
): boolean {
  if (!chatId || state.chatId !== chatId) return false;
  if (projectId && state.projectId !== projectId) return false;
  return true;
}

/**
 * Uma resposta/evento pode substituir o estado atual?
 *
 * Para a mesma conversa, a revisão só anda para frente: uma resposta atrasada
 * de uma sincronização antiga não sobrescreve o conteúdo mais novo. Erros são
 * sempre aceitos (o painel precisa mostrar a falha), e trocar de conversa
 * sempre vale.
 */
export function previewSupersedes(
  current: Pick<PreviewState, "projectId" | "chatId" | "revision" | "status">,
  next: Pick<PreviewState, "projectId" | "chatId" | "revision" | "status">,
): boolean {
  if (current.chatId !== next.chatId || current.projectId !== next.projectId) {
    return true;
  }
  if (next.status === "error") return true;
  // Um workspace que ficou vazio precisa limpar o painel, mesmo que o
  // manifesto tenha sido recriado do zero (revisão menor).
  if (next.status === "empty" && current.status === "ready") return true;
  return next.revision >= current.revision;
}
