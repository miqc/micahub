import type { ActivityBlockKind, ActivityEntry, FileChange } from "../types";

/**
 * Normalização das atividades do agente.
 *
 * O OMP entrega ferramentas por nome (`bash`, `edit`, `read`, …) e argumentos
 * crus. Aqui isso vira um bloco de atividade com tipo, título e alvo legíveis.
 * Nada é inventado: quando um argumento não existe, o campo sai vazio.
 */

/** Comandos que o bloco trata como build/teste em vez de comando avulso. */
const BUILD_PATTERN =
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:build|test|check|lint|typecheck)\b|\btsc\b|\bvite\s+build\b|\bcargo\s+(?:build|test|check|clippy)\b|\bgo\s+(?:build|test|vet)\b|\b(?:pytest|jest|vitest|mocha)\b|\b(?:mvn|gradle)\b|\bdotnet\s+(?:build|test)\b|\bmake\b|\b(?:eslint|biome|prettier|ruff|mypy)\b/i;

function pick(args: unknown, keys: string[]): string | null {
  if (!args || typeof args !== "object") return null;
  for (const key of keys) {
    if (!(key in args)) continue;
    const value: unknown = (args as Record<string, unknown>)[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return null;
}

function oneLine(value: string, max = 160): string {
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length > max ? `${compact.slice(0, max)}…` : compact;
}

export type ToolBlock = {
  kind: ActivityBlockKind;
  title: string;
  /** Comando, caminho ou consulta: o alvo concreto da operação. */
  target: string;
};

/**
 * Traduz nome + argumentos de uma ferramenta do OMP em um bloco.
 *
 * Só os nomes que o OMP realmente expõe são reconhecidos; qualquer outro vira
 * um bloco genérico com o nome bruto, sem perder a execução.
 */
export function classifyTool(name: string, args: unknown): ToolBlock {
  switch (name) {
    case "bash":
    case "shell":
    case "exec": {
      const command = pick(args, ["command", "cmd", "script"]) ?? "";
      const text = oneLine(command);
      return {
        kind: BUILD_PATTERN.test(command) ? "build" : "command",
        title: BUILD_PATTERN.test(command) ? "Build e testes" : "Comando",
        target: text,
      };
    }
    case "write":
    case "create":
      return {
        kind: "file",
        title: "Criar arquivo",
        target: oneLine(pick(args, ["path", "file_path"]) ?? ""),
      };
    case "edit":
    case "apply_patch":
    case "ast_edit":
      return {
        kind: "file",
        title: "Editar arquivo",
        target: oneLine(pick(args, ["path", "file_path"]) ?? ""),
      };
    case "read":
    case "view":
      return {
        kind: "tool",
        title: "Ler arquivo",
        target: oneLine(pick(args, ["path", "file_path", "url"]) ?? ""),
      };
    case "grep":
    case "search":
    case "glob":
      return {
        kind: "tool",
        title: "Buscar no projeto",
        target: oneLine(pick(args, ["pattern", "query", "glob"]) ?? ""),
      };
    case "lsp":
      return {
        kind: "tool",
        title: "Analisar código",
        target: oneLine(
          pick(args, ["method", "operation", "query", "path"]) ?? "",
        ),
      };
    case "web_search":
    case "fetch":
    case "web_fetch":
      return {
        kind: "tool",
        title: "Consultar a web",
        target: oneLine(pick(args, ["query", "url"]) ?? ""),
      };
    case "task":
      return {
        kind: "tool",
        title: "Acionar subagente",
        target: oneLine(pick(args, ["description", "prompt", "agent"]) ?? ""),
      };
    case "debug":
      return {
        kind: "code",
        title: "Depurar processo",
        target: oneLine(pick(args, ["operation", "expression", "action"]) ?? ""),
      };
    case "todo":
      return {
        kind: "status",
        title: "Planejar tarefas",
        target: oneLine(pick(args, ["description", "title"]) ?? ""),
      };
    default:
      return { kind: "tool", title: name || "Ferramenta", target: "" };
  }
}

/**
 * Concatena saída incremental.
 *
 * O OMP manda `partialResult` cumulativo na maioria dos casos, mas eventos
 * avulsos podem trazer só o trecho novo. Quando o trecho já contém o anterior,
 * ele substitui; senão é acrescentado. Saída truncada sempre substitui, para
 * não duplicar o marcador de corte.
 */
export function mergeOutput(previous: string, chunk: string): string {
  if (!chunk) return previous;
  if (!previous) return chunk;
  if (chunk === previous) return previous;
  if (chunk.startsWith(previous)) return chunk;
  if (previous.includes("… (saída truncada)")) return chunk;
  if (previous.endsWith(chunk)) return previous;
  return `${previous}${chunk}`;
}

/** Estado exibido de um bloco, a partir do estado interno da atividade. */
export function blockState(
  entry: Pick<ActivityEntry, "status">,
): "running" | "success" | "error" | "pending" {
  switch (entry.status) {
    case "running":
      return "running";
    case "done":
      return "success";
    case "error":
      return "error";
    default:
      return "pending";
  }
}

/** Duração legível; `null` enquanto a operação não terminou. */
export function blockDuration(
  entry: Pick<ActivityEntry, "startedAt" | "endedAt">,
): string | null {
  if (!entry.endedAt) return null;
  const ms = Math.max(0, entry.endedAt - entry.startedAt);
  if (ms < 1000) return `${ms}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${Math.round(seconds % 60)}s`;
}

/** Resumo de linhas alteradas por um bloco de arquivo. */
export function blockDiff(entry: Pick<ActivityEntry, "change">):
  | { added: number; removed: number }
  | null {
  const change: FileChange | undefined = entry.change;
  if (!change) return null;
  if (change.added === 0 && change.removed === 0) return null;
  return { added: change.added, removed: change.removed };
}
