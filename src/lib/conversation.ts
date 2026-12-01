import type { AssistantMessage, ChatMessage, FileChange } from "../types";

/**
 * Operações puras sobre a conversa.
 *
 * O hook de sessão só orquestra I/O (processo, eventos, comandos); as regras de
 * como uma mensagem nasce, recebe deltas, é finalizada e recebe o resumo do
 * turno ficam aqui, testáveis sem React e sem OMP.
 */

export type DeltaBatch = { kind: "text" | "thinking"; delta: string }[];

export type TurnSummary = {
  workedMs?: number;
  changes?: FileChange[];
  aborted?: boolean;
  /** Início do turno: só a resposta nascida depois dele recebe o resumo. */
  startedAt?: number | null;
};

/** Mensagem ao vivo: o balão que recebe os deltas antes do `message_end`. */
export function createLiveMessage(
  id: string,
  model: string | null,
  at: number,
): ChatMessage {
  return {
    id,
    role: "assistant",
    text: "",
    thinking: "",
    model,
    streaming: true,
    at,
  };
}

export function appendUserTurn(
  messages: ChatMessage[],
  user: ChatMessage,
  live: ChatMessage,
): ChatMessage[] {
  return [...messages, user, live];
}

/** Acumula os deltas pendentes na bolha ao vivo, criando-a se necessário. */
export function applyDeltas(
  messages: ChatMessage[],
  liveId: string,
  batch: DeltaBatch,
  model: string | null,
  at: number,
): ChatMessage[] {
  if (batch.length === 0) return messages;

  const index = messages.findIndex((message) => message.id === liveId);
  const current =
    index === -1
      ? createLiveMessage(liveId, model, at)
      : { ...messages[index] };

  for (const item of batch) {
    if (item.kind === "text") current.text += item.delta;
    else current.thinking = (current.thinking ?? "") + item.delta;
  }
  current.streaming = true;

  if (index === -1) return [...messages, current];
  const next = messages.slice();
  next[index] = current;
  return next;
}

/**
 * Troca a bolha ao vivo pela mensagem final do OMP.
 *
 * Uma mensagem vazia (turno abortado antes do primeiro token) simplesmente
 * desaparece; um `messageId` já presente substitui a entrada em vez de duplicar
 * o texto quando o OMP reemite a mesma mensagem.
 */
export function finalizeLive(
  messages: ChatMessage[],
  liveId: string | null,
  final: AssistantMessage,
  model: string | null,
  at: number,
): ChatMessage[] {
  const withoutLive = liveId
    ? messages.filter((message) => message.id !== liveId)
    : messages;

  if (!final.text && !final.thinking) return withoutLive;

  const entry: ChatMessage = {
    id: final.messageId || liveId || `msg-${at}`,
    role: "assistant",
    text: final.text,
    thinking: final.thinking,
    model,
    stopReason: final.stopReason,
    usage: final.usage,
    streaming: false,
    at,
  };

  const existing = withoutLive.findIndex((message) => message.id === entry.id);
  if (existing === -1) return [...withoutLive, entry];

  const next = withoutLive.slice();
  next[existing] = { ...next[existing], ...entry };
  return next;
}

/** Remove a bolha ao vivo que nunca recebeu conteúdo. */
export function dropEmptyLive(
  messages: ChatMessage[],
  liveId: string | null,
): ChatMessage[] {
  if (!liveId) return messages;
  return messages.filter(
    (message) =>
      !(
        message.id === liveId &&
        !message.text.trim() &&
        !(message.thinking ?? "").trim()
      ),
  );
}

/**
 * Grava o resumo do turno na última resposta.
 *
 * `startedAt` impede que um turno antigo (sem `prompt_result`) carimbe a
 * resposta de outro turno com duração e arquivos errados.
 */
export function settleTurn(
  messages: ChatMessage[],
  summary: TurnSummary,
): ChatMessage[] {
  let target = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === "assistant") {
      target = index;
      break;
    }
  }
  if (target === -1) return messages;

  const message = messages[target];
  if (
    typeof summary.startedAt === "number" &&
    message.at < summary.startedAt &&
    !message.streaming
  ) {
    return messages;
  }

  const next = messages.slice();
  next[target] = {
    ...message,
    streaming: false,
    workedMs: summary.workedMs ?? message.workedMs,
    fileChanges:
      summary.changes && summary.changes.length > 0
        ? summary.changes
        : message.fileChanges,
    aborted: summary.aborted || message.aborted,
  };
  return next;
}

/**
 * Encerra o turno quando o processo cai ou a comunicação falha.
 *
 * Sem isso a bolha ao vivo continuaria "escrevendo" para sempre, porque o
 * `prompt_result` nunca chegaria.
 */
export function interruptStreaming(
  messages: ChatMessage[],
  options: { keepEmpty?: boolean } = {},
): ChatMessage[] {
  const hasLive = messages.some((message) => message.streaming);
  if (!hasLive) return messages;

  const next: ChatMessage[] = [];
  for (const message of messages) {
    if (!message.streaming) {
      next.push(message);
      continue;
    }
    const empty = !message.text.trim() && !(message.thinking ?? "").trim();
    if (empty && !options.keepEmpty) continue;
    next.push({ ...message, streaming: false, aborted: true });
  }
  return next;
}

/** Consolida mudanças repetidas do mesmo arquivo em uma linha por arquivo. */
export function mergeChanges(changes: FileChange[]): FileChange[] {
  const files = new Map<string, FileChange>();
  for (const change of changes) {
    const key = change.path.replace(/\\/g, "/").toLowerCase();
    const current = files.get(key);
    if (!current) {
      files.set(key, { ...change });
      continue;
    }
    current.added += change.added;
    current.removed += change.removed;
    if (current.op !== change.op) {
      if (current.op === "create") continue;
      current.op =
        change.op === "create"
          ? "create"
          : change.op === "delete"
            ? "delete"
            : current.op;
    }
  }
  return [...files.values()];
}

