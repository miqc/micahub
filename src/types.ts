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

/** Tarefa do plano do agente. */
export type TodoTask = {
  content: string;
  /** `pending`, `in_progress` ou `completed`. */
  status: string;
};

/** Fase do plano: agrupa tarefas relacionadas. */
export type TodoPhase = {
  name: string;
  tasks: TodoTask[];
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
  /** Plano de tarefas do agente, quando existe. */
  todos: TodoPhase[];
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
  | {
      type: "toolUpdate";
      id: string;
      /** Saída parcial acumulada (o OMP reenvia o texto inteiro). */
      output: string;
    }
  | {
      type: "toolEnd";
      id: string;
      name: string;
      isError: boolean;
      /** Saída final completa da ferramenta. */
      output: string;
      /** Duração medida pelo OMP, quando informada (`bash`). */
      durationMs: number | null;
      /** Diff textual devolvido por `edit`/`write`, quando houver. */
      diff: string | null;
    }
  | { type: "fileChange"; id: string; change: FileChange }
  | { type: "activity"; level: string; source: string; message: string }
  | {
      type: "promptResult";
      status: string;
      sessionSettled: boolean;
      /** Arquivos que o turno produziu no workspace. */
      files: TurnFile[];
    }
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

/** Conversa com workspace exclusivo (projeto → chat → workspace). */
export type ChatView = {
  projectId: string;
  chatId: string;
  workspaceId: string;
  projectPath: string;
  workspacePath: string;
  sessionFile: string | null;
  /** Documento de entrada do Preview desta conversa. */
  entry: string | null;
  previewDismissed: boolean;
  createdAt: number;
  updatedAt: number;
  /** O snapshot inicial não copiou todo o projeto (limite). */
  truncated: boolean;
};

/** Resultado de abrir/criar uma conversa: identidade + processo. */
export type ChatLaunch = {
  chat: ChatView | null;
  launch: Launch;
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
  /** Categoria personalizada do histórico; `null` = agrupada por data. */
  category?: string | null;
  /** Fixada no topo do histórico pelo usuário. */
  pinned?: boolean;
  /** Workspace dono da sessão; `null` em sessão legada ainda não adotada. */
  chatId?: string | null;
  workspaceId?: string | null;
  projectId?: string | null;
  /** Nome do projeto, para o histórico não exibir o workspace. */
  projectName?: string | null;
};

/** Categoria criada pelo usuário para agrupar conversas do histórico. */
export type ChatCategory = {
  id: string;
  name: string;
  createdAt: number;
};

export type SessionHistoryMessage = {
  id: string;
  role: string;
  /** Arquivos que esta mensagem gerou (registrados pelo MicaHub). */
  files?: TurnFile[];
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
  /** Modelo com que a conversa foi usada (`provider/modelo`). */
  model?: string | null;
  messages: SessionHistoryMessage[];
};

/** Imagem anexada a uma mensagem: base64 + MIME, como o OMP espera. */
export type ImageAttachment = {
  data: string;
  mimeType: string;
  /** Nome do arquivo, só para exibir o anexo no chat. */
  name: string;
};

/**
 * Arquivo que o turno criou ou alterou no workspace.
 *
 * Vem do backend (diferença entre dois snapshots do workspace), então inclui
 * arquivos gerados por comando de shell, não só os escritos pela ferramenta.
 */
export type TurnFile = {
  /** Caminho absoluto, como o OMP reporta nas mudanças de ferramenta. */
  path: string;
  /** Caminho relativo ao workspace: é o que o Preview entende. */
  rel: string;
  op: "create" | "update" | string;
  size: number;
};

export type ChatMessage = {
  id: string;
  /**
   * Id da mensagem no OMP (`messageId`). O `id` acima é a identidade de render
   * e nunca muda, para a bolha não remontar quando chega o `message_end`.
   */
  sourceId?: string | null;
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
  /** Atividades executadas no turno, congeladas quando ele termina. */
  turnActivity?: ActivityEntry[];
  /** Arquivos que o turno criou/alterou, para os cartões de anexo. */
  files?: TurnFile[];
  /** Imagens enviadas junto da mensagem. */
  images?: ImageAttachment[];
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

/** Tipo do bloco de atividade mostrado na interface. */
export type ActivityBlockKind =
  | "command"
  | "code"
  | "tool"
  | "build"
  | "file"
  | "status";

export type ActivityEntry = {
  id: string;
  kind: "tool" | "log" | "status";
  name: string;
  /** Rótulo legível; ausente em logs. */
  label?: string;
  category?: ToolCategory;
  /** Classificação do bloco, derivada do nome e dos argumentos da ferramenta. */
  block?: ActivityBlockKind;
  /** Alvo da operação: comando, caminho ou consulta. */
  target?: string;
  /** Saída acumulada (parcial durante a execução, final ao concluir). */
  output?: string;
  /** Argumentos originais da chamada, como o OMP enviou. */
  args?: unknown;
  /** Duração medida pelo OMP (`wallTimeMs`), quando informada. */
  durationMs?: number;
  /** Diff textual devolvido pela ferramenta, quando houver. */
  diff?: string;
  /**
   * O que o agente está fazendo, em uma linha (intenção declarada na chamada
   * ou rótulo derivado). É o texto do status acima do campo de digitação.
   */
  statusText?: string;
  /**
   * Mensagem do assistente que estava em cena quando a atividade começou. É o
   * que garante a ordem cronológica: o bloco aparece logo depois dela, antes do
   * texto seguinte.
   */
  afterMessageId?: string | null;
  /** Mudança de arquivo associada à chamada, quando houve. */
  change?: FileChange;
  detail?: string;
  level?: string;
  status: "running" | "done" | "error" | "info" | "warning";
  startedAt: number;
  endedAt?: number;
};

/** Situação da chave de um provedor configurado. */
export type ProviderStatus = {
  provider: string;
  configured: boolean;
  email: string | null;
  /** Saldo em USDC, como string decimal vinda da API. */
  balance: string | null;
  /** A chave está gravada, mas a API recusou (rede, chave revogada). */
  problem: string | null;
};

export type InferHubAccount = {
  email: string | null;
  displayName: string | null;
  status: string | null;
  balance: string;
  fiatPending: string;
  publisherEarnings: string;
  roles: string[];
};

/** Linha de consumo do InferHub (por modelo ou por provedor). */
export type InferHubUsageRow = {
  label: string;
  key: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cost: number;
  /** Quanto teria custado no preço oficial, menos o cobrado. */
  saved: number;
};

export type InferHubReport = {
  range: string;
  from: string | null;
  to: string | null;
  models: InferHubUsageRow[];
  providers: InferHubUsageRow[];
  total: {
    requests: number;
    inputTokens: number;
    outputTokens: number;
    cost: number;
    saved: number;
  };
  account: InferHubAccount;
};

/** Custo de hoje de um modelo, como o chat mostra. */
export type ModelDaily = {
  /** Identificador como o OMP reporta (`cb/deepseek-v4.1-flash-sg`). */
  model: string;
  label: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cost: number;
  saved: number;
  /** Custo de todos os modelos hoje, para dar contexto. */
  dayCost: number;
};

/** Faixa de ask publicada: preço e quantos provedores a oferecem. */
export type PriceTier = {
  price: number;
  available: number;
};

/** Modelo do catálogo público da InferHub (preços em US$ por milhão de tokens). */
export type CatalogModel = {
  id: string;
  name: string;
  provider: string;
  /** Upstream responsável (Anthropic, Alibaba Token Plan, …). */
  upstream: string;
  upstreamPrefix: string;
  /** `alias` (auto-roteado) ou `route` (`prefixo/modelo`). */
  kind: "alias" | "route" | string;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  modalities: string[];
  reasoningLevels: string[];
  supportsCache: boolean;
  /** Acerto de cache publicado pela InferHub (0–1). */
  cacheHitRate: number | null;
  /** Menor ask publicado, US$/Mtok. `null` quando ninguém está roteando. */
  input: number | null;
  output: number | null;
  /** Todas as faixas de ask (preço + provedores disponíveis). */
  inputTiers?: PriceTier[];
  outputTiers?: PriceTier[];
  /** Soma dos provedores com ask de entrada. */
  availableProviders?: number;
  /** Preço oficial de referência do upstream. */
  officialInput: number | null;
  officialOutput: number | null;
  available: boolean;
  free: boolean;
};

export type ModelsState = {
  syncedAt: number | null;
  source: string;
  stale: boolean;
  models: CatalogModel[];
  stack: string[];
  /** Chaves `provedor::id` favoritadas; independem do stack. */
  favorites: string[];
  warning: string | null;
};

/** Estado do workspace de Instant Preview de um projeto. */
export type PreviewStatus = "ready" | "empty" | "error";

/** Tipo do conteúdo do arquivo de entrada. */
export type PreviewKind = "html" | "pdf" | "image";

/** Modo de visualização do preview. */
export type PreviewDevice = "desktop" | "mobile";

export type PreviewState = {
  /** Identificadores da instância: todo evento carrega os três. */
  projectId: string;
  chatId: string;
  workspaceId: string;
  status: PreviewStatus;
  /** Tipo do conteúdo; `null` quando não há nada visualizável. */
  kind: PreviewKind | null;
  /** URL do protocolo interno, com `?v=` para invalidar cache. */
  url: string | null;
  /** Arquivo de entrada, relativo ao workspace da conversa. */
  entry: string | null;
  /** Páginas HTML produzidas nesta conversa, para o seletor do painel. */
  pages: string[];
  /** Arquivos sincronizados, relativos ao workspace da conversa. */
  files: string[];
  /** Sobe a cada alteração real de conteúdo; eventos antigos são descartados. */
  revision: number;
  /** Instante da última alteração, em milissegundos desde a época. */
  updatedAt: number;
  /** Motivo de falha ou de arquivos que não puderam ser copiados. */
  error: string | null;
};

/** Configuração inicial vista pelo onboarding. */
export type OnboardingState = {
  /** A experiência já foi concluída alguma vez. */
  completed: boolean;
  /** Existe chave do InferHub gravada (pode estar revogada). */
  keyConfigured: boolean;
  /** Quantos modelos estão no stack. */
  stackLen: number;
};
