export type RunStatus =
  | "starting"
  | "ready"
  | "streaming"
  | "idle"
  | "stopped"
  | "error";

export type OmpUsage = {
  input: number;
  output: number;
  total: number;
  cost: number;
};

export type AssistantMessage = {
  messageId: string;
  text: string;
  thinking: string;
  toolCalls: { id: string; name: string; arguments: unknown }[];
  stopReason: string | null;
  usage: OmpUsage | null;
};

export type ModelCost = {
  input: number;
  output: number;
};

export type ModelInfo = {
  id: string;
  name: string;
  provider: string;
  contextWindow: number | null;
  reasoning: boolean;
  cost: ModelCost | null;
};

/** Papel que um modelo desempenha no OMP (atribuído pelo próprio OMP). */
export type ModelRole = {
  role: string;
  label: string;
  auto: boolean;
};

/** Linha do seletor de modelos do OMP: papéis e níveis de raciocínio. */
export type ModelEntry = {
  id: string;
  provider: string;
  name: string;
  roles: ModelRole[];
  /** Níveis aceitos por este modelo (alguns vão até `xhigh`, outros `max`). */
  thinking: string[];
  thinkingLevel: string | null;
  current: boolean;
};

export type SessionInfo = {
  sessionId: string | null;
  sessionFile: string | null;
  model: string | null;
  provider: string | null;
  contextWindow: number | null;
  contextTokens: number | null;
  contextPercent: number | null;
  messageCount: number | null;
  /** Nível de raciocínio efetivo do modelo atual. */
  thinkingLevel: string | null;
  /** Níveis aceitos pelo modelo atual. */
  thinkingLevels: string[];
};

export type OmpEvent =
  | { type: "ready"; protocolVersion: number }
  | { type: "status"; status: RunStatus }
  | { type: "sessionInfo"; session: SessionInfo }
  | { type: "delta"; messageId: string; kind: "text" | "thinking"; delta: string }
  | { type: "message"; message: AssistantMessage }
  | { type: "models"; models: ModelInfo[] }
  | { type: "modelCatalog"; models: ModelEntry[] }
  | {
      type: "toolStart";
      id: string;
      name: string;
      /** Rótulo legível resolvido pelo registro de ferramentas do processo. */
      label: string;
      category: ToolCategory;
      /** Resumo dos argumentos, pronto para exibir. */
      detail: string;
      args: unknown;
    }
  | { type: "toolUpdate"; id: string; preview: string }
  | {
      type: "toolEnd";
      id: string;
      name: string;
      isError: boolean;
      preview: string;
    }
  | { type: "fileChange"; change: FileChange }
  | { type: "activity"; level: string; source: string; message: string }
  | { type: "promptResult"; status: string; sessionSettled: boolean }
  | { type: "exited"; code: number | null }
  | { type: "error"; message: string };

export type Environment = {
  configuredPath: string;
  executable: string;
  workingDirectory: string;
  exists: boolean;
  note: string | null;
};

export type Launch = {
  executable: string;
  workingDirectory: string;
  note: string | null;
  pid: number;
  autoApprove: boolean;
};

export type FileChange = {
  path: string;
  op: "create" | "update" | "delete" | string;
  added: number;
  removed: number;
};

export type SessionSummary = {
  id: string;
  path: string;
  title: string;
  cwd: string | null;
  /** Última gravação da sessão, em milissegundos desde a época. */
  updatedAt: number;
};

export type SessionHistoryMessage = {
  id: string;
  role: string;
  text: string;
  thinking: string;
  provider: string | null;
  model: string | null;
  at: string | null;
};

export type SessionHistory = {
  id: string;
  path: string;
  title: string | null;
  cwd: string | null;
  messages: SessionHistoryMessage[];
};

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  thinking?: string;
  /** Nome do modelo que respondeu, capturado no envio da mensagem. */
  model?: string | null;
  streaming?: boolean;
  stopReason?: string | null;
  usage?: OmpUsage | null;
  aborted?: boolean;
  /** Duração total do turno, do envio até o resultado. */
  workedMs?: number;
  /** Arquivos criados/alterados/removidos no turno. */
  fileChanges?: FileChange[];
  at: number;
};

export type ToolCategory =
  | "read"
  | "edit"
  | "shell"
  | "search"
  | "network"
  | "agent"
  | "other";

export type ActivityEntry = {
  id: string;
  kind: "tool" | "log";
  name: string;
  /** Rótulo legível; ausente em logs. */
  label?: string;
  category?: ToolCategory;
  detail?: string;
  preview?: string;
  level?: string;
  status: "running" | "done" | "error" | "info" | "warning";
  startedAt: number;
  endedAt?: number;
};
