import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  appendActivityOutput,
  patchActivity,
  toolsSince,
  upsertActivity,
  upsertTurnStatus,
} from "../lib/activity";
import { classifyTool, toolStatus } from "../lib/activity-blocks";
import { pollHistory } from "../lib/history";
import { resumeModelFallback } from "../lib/models";
import { normalizePath, samePath } from "../lib/paths";
import {
  NO_PLAN_TRACKING,
  planIsStale,
  trackPlan,
  trackTurnEnded,
  type PlanTracking,
} from "../lib/todos";
import {
  applyDeltas,
  appendUserTurn,
  createLiveMessage,
  dropEmptyLive,
  finalizeLive,
  historyMessages,
  interruptStreaming,
  settleTurn,
  type DeltaBatch,
} from "../lib/conversation";
import type {
  ActivityEntry,
  ChatLaunch,
  ChatMessage,
  ChatView,
  Environment,
  TurnFile,
  FileChange,
  ImageAttachment,
  Launch,
  ModelEntry,
  ModelInfo,
  OmpEvent,
  RunStatus,
  SessionHistory,
  SessionInfo,
  SessionSummary,
} from "../types";

/** Canal de eventos de cada painel; o backend publica no canal do slot. */
const CHANNELS = ["omp://event", "omp://event/2"] as const;

export const inTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

function modelLabelFor(
  models: ModelInfo[],
  provider: string | null,
  model: string | null,
) {
  if (!model) return null;
  const found =
    models.find(
      (item) =>
        item.id === model && (!provider || item.provider === provider),
    ) ?? models.find((item) => item.id === model);
  return found?.name ?? model;
}

function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Ponte entre a interface e o processo do OMP.
 *
 * O hook só orquestra: traduz eventos em estado (via operações puras de
 * `lib/conversation` e `lib/activity`) e dispara comandos. Nada de regra de
 * apresentação aqui.
 */
/**
 * Uma sessão viva do OMP.
 *
 * `slot` 0 é o painel principal; `slot` 1 é o painel ao lado. Cada slot tem
 * processo, estado e canal de eventos próprios — é o que permite digitar nas
 * duas conversas ao mesmo tempo.
 */
export function useOmpSession(
  projectId: string | null,
  slot: 0 | 1 = 0,
  restoreActive = true,
) {
  const [phase, setPhase] = useState<RunStatus>("stopped");
  const [connected, setConnected] = useState(false);
  const [session, setSession] = useState<SessionInfo | null>(null);
  // Conversa com workspace exclusivo. A identidade vem do backend e sobrevive
  // a reinícios; o arquivo de sessão do OMP é um detalhe dela.
  const [chat, setChat] = useState<ChatView | null>(null);
  /** Plano que sobrou de um turno interrompido (deixa de valer até ser trocado). */
  const [planTracking, setPlanTracking] =
    useState<PlanTracking>(NO_PLAN_TRACKING);
  const [models, setModels] = useState<ModelInfo[]>([]);
  // Catálogo do OMP: papéis de cada modelo e o nível de raciocínio por modelo.
  const [catalog, setCatalog] = useState<ModelEntry[]>([]);
  // Papéis do OMP (default/smol/slow/plan/vision…) e o modelo de cada um.
  const [roles, setRoles] = useState<Record<string, string>>({});
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const [environment, setEnvironment] = useState<Environment | null>(null);
  const [launch, setLaunch] = useState<Launch | null>(null);
  const [autoApprove, setAutoApprove] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // Conta turnos concluídos: é o gatilho para atualizar o custo do dia.
  const [turnCount, setTurnCount] = useState(0);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  // Caminho da conversa que está sendo reaberta (bloqueia cliques repetidos).
  const [resuming, setResuming] = useState<string | null>(null);

  const liveId = useRef<string | null>(null);
  // Modelo vigente no momento do envio: cada resposta é rotulada com ele,
  // mesmo que o usuário troque de modelo enquanto ela chega.
  const pendingModel = useRef<string | null>(null);
  // Resumo do turno corrente: quando começou e o que foi alterado no disco.
  const turnStartedAt = useRef<number | null>(null);
  const turnChanges = useRef<FileChange[]>([]);
  // Espelho da lista de atividades: `finishTurn` precisa dela sem recriar o
  // callback a cada evento (o que reassinaria o listener do OMP).
  const activityRef = useRef<ActivityEntry[]>([]);
  // Espelho da conversa: a ferramenta precisa saber qual mensagem do assistente
  // estava em cena quando começou, para se ancorar nela.
  const messagesRef = useRef<ChatMessage[]>([]);
  // Arquivo da sessão ativa: o título é buscado nele, não no diretório todo.
  const sessionFileRef = useRef<string | null>(null);
  // Espelho do estado da sessão para os handlers de evento (sem re-registro).
  const sessionRef = useRef<SessionInfo | null>(null);
  // Espelho da conversa e do projeto para callbacks sem re-registro.
  const chatRef = useRef<ChatView | null>(null);
  const projectRef = useRef<string | null>(projectId);
  /** Conversa em abertura agora: barra o mesmo pedido antes do próximo render. */
  const openingRef = useRef<string | null>(null);
  // Espelho do rastreio do plano para os handlers de evento.
  const planTrackingRef = useRef<PlanTracking>(NO_PLAN_TRACKING);
  // Primeira mensagem do usuário nesta conversa: semente do título.
  const firstMessageRef = useRef<string | null>(null);
  // Trava de envio: um segundo Enter (ou um atalho) não abre outro turno.
  const busy = useRef(false);
  const seq = useRef(0);
  // Stack alterado durante um turno: reinicia o OMP quando ele voltar a ocioso.
  const pendingReload = useRef(false);
  const reloadRef = useRef<(() => Promise<void>) | null>(null);

  // Deltas recebidos são acumulados e aplicados uma vez por frame: o OMP pode
  // mandar vários pedaços no mesmo tick, e um `setState` por pedaço fazia a
  // interface redesenhar a conversa toda em sequência.
  const deltaBuffer = useRef<DeltaBatch>([]);
  const deltaFrame = useRef<number | null>(null);

  const cancelDeltaFrame = useCallback(() => {
    if (deltaFrame.current !== null) {
      cancelAnimationFrame(deltaFrame.current);
      deltaFrame.current = null;
    }
    deltaBuffer.current = [];
  }, []);

  const flushDeltas = useCallback(() => {
    deltaFrame.current = null;
    const batch = deltaBuffer.current;
    if (batch.length === 0) return;
    deltaBuffer.current = [];

    // O id da bolha ao vivo é definido fora do updater: um updater roda duas
    // vezes em modo estrito e não pode ter efeito colateral.
    if (!liveId.current) liveId.current = `live-${++seq.current}`;
    const id = liveId.current;
    const model = pendingModel.current;
    setMessages((prev) => applyDeltas(prev, id, batch, model, Date.now()));
  }, []);

  // Timers da atualização do título: o OMP o gera depois do primeiro turno.
  const titleTimers = useRef<number[]>([]);
  // Timers do histórico: a conversa precisa aparecer na lista assim que a
  // mensagem é enviada, antes de o turno terminar.
  const historyTimers = useRef<number[]>([]);

  /**
   * Busca o título da sessão ativa e atualiza só a entrada dela na lista.
   *
   * O OMP gera o título em segundo plano (`autoTitle`) e o grava no arquivo da
   * sessão; até ele chegar, a lista mostra a primeira mensagem como nome. Duas
   * tentativas curtas cobrem a latência sem varrer o diretório inteiro.
   */
  const refreshActiveTitle = useCallback(async (path: string) => {
    if (!inTauri) return;
    try {
      const summary = await invoke<SessionSummary | null>(
        "omp_session_summary",
        { path },
      );
      if (!summary) return;
      setSessions((prev) =>
        prev.map((item) => (item.path === summary.path ? summary : item)),
      );
    } catch {
      // Título é complementar: uma falha de leitura não afeta a conversa.
    }
  }, []);

  /**
   * Pede um título ao modelo, em segundo plano.
   *
   * Uma vez por conversa: o backend guarda o resultado e devolve o existente
   * se já houver, então repetir a chamada não custa tokens. A lista é
   * atualizada só naquela linha, sem recarregar o histórico.
   */
  const requestTitle = useCallback(async (path: string, seed: string) => {
    if (!inTauri || !seed.trim()) return;
    try {
      const title = await invoke<string | null>("omp_generate_title", {
        path,
        seed,
      });
      if (!title) return;
      setSessions((prev) =>
        prev.map((item) => (item.path === path ? { ...item, title } : item)),
      );
    } catch {
      // Título é complementar: falhar aqui não afeta a conversa.
    }
  }, []);

  const scheduleTitleRefresh = useCallback(
    (path: string | null) => {
      for (const timer of titleTimers.current) window.clearTimeout(timer);
      titleTimers.current = [];
      if (!path) return;
      // Uma leitura curta depois do turno: se o OMP gravou um título, ele
      // substitui o nome derivado da primeira mensagem.
      titleTimers.current.push(
        window.setTimeout(() => void refreshActiveTitle(path), 5_000),
      );
    },
    [refreshActiveTitle],
  );

  useEffect(
    () => () => {
      for (const timer of titleTimers.current) window.clearTimeout(timer);
      for (const timer of historyTimers.current) window.clearTimeout(timer);
    },
    [],
  );

  const refreshRoles = useCallback(async () => {
    if (!inTauri) return;
    try {
      setRoles(await invoke<Record<string, string>>("omp_model_roles", { slot }));
    } catch {
      // Papéis são complementares: sem eles a interface continua utilizável.
    }
  }, []);

  useEffect(() => {
    activityRef.current = activity;
  }, [activity]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    chatRef.current = chat;
  }, [chat]);

  useEffect(() => {
    projectRef.current = projectId;
  }, [projectId]);

  const modelName = useMemo(() => {
    const current =
      models.find(
        (model) =>
          model.id === session?.model && model.provider === session?.provider,
      ) ?? models.find((model) => model.id === session?.model);
    return current?.name ?? session?.model ?? null;
  }, [models, session?.model, session?.provider]);

  // Projeto cujo histórico está em foco: cada projeto vê só o seu.
  const sessionsScope = useRef<string | null>(null);
  const scopeReady = useRef(false);

  const refreshSessions = useCallback(async () => {
    if (!inTauri) return null;
    try {
      const list = await invoke<SessionSummary[]>("omp_sessions", {
        projectId: sessionsScope.current,
      });
      setSessions(list);
      return list;
    } catch {
      // Histórico é complementar: uma falha de leitura não interrompe a conversa.
      return null;
    }
  }, []);

  /**
   * Garante que a conversa apareça no histórico assim que o usuário envia.
   *
   * O OMP cria o arquivo da sessão só quando aceita o primeiro turno (~1 s) e
   * é a mensagem do usuário gravada nele que dá nome e posição à conversa na
   * lista. Uma leitura única chegaria antes disso; por isso o histórico é
   * relido em tentativas curtas até a sessão aparecer — sem esperar o turno
   * terminar. Depois da primeira tentativa bem-sucedida, nada mais é agendado.
   */
  const ensureSessionListed = useCallback(
    (path: string | null) => {
      for (const timer of historyTimers.current) window.clearTimeout(timer);
      historyTimers.current = [];
      const key = path ? normalizePath(path) : null;
      pollHistory(
        refreshSessions,
        // Sem caminho ainda (sessão nova, arquivo ainda não criado) não há
        // como confirmar a entrada: as tentativas continuam até o fim e o
        // `sessionInfo` com o arquivo dispara uma nova rodada.
        (list) =>
          key !== null && list.some((item) => normalizePath(item.path) === key),
        (run, delay) => {
          historyTimers.current.push(window.setTimeout(run, delay));
        },
      );
    },
    [refreshSessions],
  );

  /**
   * Define o projeto em foco e recarrega o histórico dele. O backend lista a
   * raiz original e o workspace de cada conversa do projeto.
   */
  const setSessionsScope = useCallback(
    (project: string | null) => {
      const normalized = project && project.trim().length > 0 ? project : null;
      const first = !scopeReady.current;
      if (!first && sessionsScope.current === normalized) return;
      sessionsScope.current = normalized;
      scopeReady.current = true;
      // Na primeira definição a lista pode ter vindo do fetch inicial: limpar
      // ali só faria a barra piscar vazia. Nas trocas, limpar é o correto.
      if (!first) setSessions([]);
      void refreshSessions();
    },
    [refreshSessions],
  );

  /** Reinicia o estado do turno (troca de sessão, novo envio, encerramento). */
  const resetTurn = useCallback(() => {
    cancelDeltaFrame();
    liveId.current = null;
    pendingModel.current = null;
    turnStartedAt.current = null;
    turnChanges.current = [];
  }, [cancelDeltaFrame]);

  /** Fecha o turno: grava duração, arquivos e atividades na resposta. */
  const finishTurn = useCallback((aborted: boolean, files?: TurnFile[]) => {
    const started = turnStartedAt.current;
    const changes = turnChanges.current;
    turnStartedAt.current = null;
    turnChanges.current = [];
    if (started === null) return;

    // Sem isso os blocos desapareceriam no instante em que o turno fecha: a
    // conversa só mostra atividade enquanto `streaming`.
    const activity = toolsSince(activityRef.current, started);

    setMessages((prev) =>
      settleTurn(prev, {
        workedMs: Date.now() - started,
        changes,
        aborted,
        activity,
        files,
        startedAt: started,
      }),
    );
  }, []);

  const pushLog = useCallback(
    (entry: Omit<ActivityEntry, "id" | "kind" | "startedAt"> & { name: string }) => {
      setActivity((prev) =>
        upsertActivity(prev, {
          id: `log-${++seq.current}`,
          kind: "log",
          startedAt: Date.now(),
          ...entry,
        }),
      );
    },
    [],
  );

  const handleEvent = useCallback(
    (event: OmpEvent) => {
      switch (event.type) {
        case "status":
          setPhase(event.status);
          if (event.status === "stopped") setConnected(false);
          // O stack mudou enquanto o agente trabalhava: agora é seguro reler o
          // models.yml (o reinício usa --resume e preserva a conversa).
          if (event.status !== "streaming" && pendingReload.current) {
            pendingReload.current = false;
            window.setTimeout(() => void reloadRef.current?.(), 0);
          }
          break;
        case "ready":
          setConnected(true);
          break;
        case "sessionInfo": {
          // Plano novo publicado pelo agente: o interrompido perde a validade.
          const tracking = trackPlan(
            planTrackingRef.current,
            event.session.todos,
          );
          if (tracking !== planTrackingRef.current) {
            planTrackingRef.current = tracking;
            setPlanTracking(tracking);
          }
          // Arquivo anterior: comparado antes de gravar o novo, para saber se
          // o OMP acabou de criar (ou trocar para uma continuação) a sessão.
          const previousFile = sessionFileRef.current;
          sessionRef.current = event.session;
          setSession(event.session);
          sessionFileRef.current = event.session.sessionFile;
          // O OMP pode criar uma continuação; a conversa é a mesma.
          if (event.session.sessionFile) {
            const file = event.session.sessionFile;
            setChat((current) =>
              current ? { ...current, sessionFile: file } : current,
            );
            // Sessão nova ganhou arquivo: o histórico pode listá-la agora,
            // antes do fim do turno.
            if (
              !previousFile ||
              normalizePath(previousFile) !== normalizePath(file)
            ) {
              ensureSessionListed(file);
            }
          }
          break;
        }
        case "models":
          setModels(event.models);
          break;
        case "modelCatalog":
          setCatalog(event.models);
          break;
        case "delta": {
          // Delta de um turno que já fechou (chegou depois do `prompt_result`)
          // abriria uma bolha fantasma: só acumula com turno em andamento.
          if (turnStartedAt.current === null) break;
          deltaBuffer.current.push({ kind: event.kind, delta: event.delta });
          if (deltaFrame.current === null) {
            deltaFrame.current = requestAnimationFrame(flushDeltas);
          }
          break;
        }
        case "message": {
          // O `message_end` traz o conteúdo completo: o buffer pendente é
          // descartado para não duplicar texto depois da mensagem final.
          cancelDeltaFrame();
          const final = event.message;
          const currentLive = liveId.current;
          liveId.current = null;
          setMessages((prev) =>
            finalizeLive(prev, currentLive, final, pendingModel.current, Date.now()),
          );
          break;
        }
        case "toolStart": {
          const now = Date.now();
          // Classificação no cliente: o nome e os argumentos crus já chegam do
          // processo; o tipo do bloco é decisão de apresentação.
          const block = classifyTool(event.name, event.args);
          // Âncora: a última resposta do assistente já visível. O id de render é
          // estável, então a âncora sobrevive ao fim do turno.
          const anchor = [...messagesRef.current]
            .reverse()
            .find((message) => message.role === "assistant");
          setActivity((prev) =>
            upsertActivity(prev, {
              id: event.id,
              kind: "tool",
              name: event.name,
              label: block.title,
              category: event.category,
              block: block.kind,
              target: block.target,
              afterMessageId: anchor?.id ?? null,
              detail: event.detail,
              // Argumentos crus: o bloco da conversa mostra o comando/código
              // exatamente como o agente pediu.
              args: event.args,
              status: "running",
              // O que o agente está fazendo, para o status acima do campo de
              // digitação e para a linha de atividades.
              statusText: toolStatus(event.name, event.args, block),
              startedAt: now,
            }),
          );
          break;
        }
        case "toolUpdate":
          setActivity((prev) =>
            appendActivityOutput(prev, event.id, event.output),
          );
          break;
        case "toolEnd":
          setActivity((prev) =>
            patchActivity(prev, event.id, {
              status: event.isError ? "error" : "done",
              // A saída final substitui a parcial: é o resultado completo, não
              // o último pedaço que chegou.
              output: event.output || undefined,
              diff: event.diff ?? undefined,
              durationMs: event.durationMs ?? undefined,
              endedAt: Date.now(),
            }),
          );
          break;
        case "fileChange":
          turnChanges.current.push(event.change);
          // O bloco da ferramenta mostra o diff junto da operação que o causou.
          setActivity((prev) =>
            patchActivity(prev, event.id, { change: event.change }),
          );
          break;
        case "activity":
          pushLog({
            name: event.source || "omp",
            detail: event.message,
            level: event.level,
            status:
              event.level === "error"
                ? "error"
                : event.level === "warning"
                  ? "warning"
                  : "info",
          });
          break;
        case "promptResult": {
          // Bolha criada no envio e nunca preenchida não pode continuar
          // exibindo as três bolinhas depois que o turno terminou.
          cancelDeltaFrame();
          const currentLive = liveId.current;
          liveId.current = null;
          if (currentLive) {
            setMessages((prev) => dropEmptyLive(prev, currentLive));
          }
          if (event.status === "aborted") {
            pushLog({
              name: "micahub",
              detail: "Execução interrompida.",
              status: "warning",
            });
            // O plano interrompido não representa mais execução: só volta a
            // valer quando o agente publicar outro.
            const tracking = trackTurnEnded(
              planTrackingRef.current,
              sessionRef.current?.todos ?? [],
              true,
            );
            planTrackingRef.current = tracking;
            setPlanTracking(tracking);
          }
          setActivity((prev) =>
            upsertTurnStatus(
              prev,
              event.status === "aborted" ? "warning" : "done",
              Date.now(),
            ),
          );
          finishTurn(event.status === "aborted", event.files);
          // Custo do dia é recalculado a cada turno encerrado (inclusive
          // interrompido, porque o que rodou já foi cobrado).
          setTurnCount((count) => count + 1);
          // A conversa acabou de ser gravada: a lista do histórico muda de
          // título, posição e, na primeira mensagem, passa a existir.
          void refreshSessions();
          // O título é gerado depois: busca de novo sem custo de rede.
          scheduleTitleRefresh(sessionFileRef.current);
          // Primeiro turno: pede um título ao modelo, em segundo plano.
          if (sessionFileRef.current && firstMessageRef.current) {
            void requestTitle(sessionFileRef.current, firstMessageRef.current);
          }
          break;
        }
        case "exited":
          pendingReload.current = false;
          setConnected(false);
          // Sem processo não há sessão ativa: manter o `sessionFile` anterior
          // faria o histórico destacar uma conversa que não está aberta.
          setSession(null);
          sessionRef.current = null;
          // Sem `prompt_result` o turno não fecha sozinho: encerra a bolha ao
          // vivo para a interface não ficar "escrevendo" para sempre.
          cancelDeltaFrame();
          liveId.current = null;
          setMessages((prev) => interruptStreaming(prev));
          setActivity((prev) => upsertTurnStatus(prev, "error", Date.now()));
          finishTurn(true);
          pushLog({
            name: "omp",
            detail:
              event.code === null || event.code === 0
                ? "OMP encerrado."
                : `OMP encerrado com código ${event.code}.`,
            status: event.code === null || event.code === 0 ? "info" : "error",
          });
          break;
        case "error":
          // Erro de frame é recuperável: o turno continua e o aviso fica na
          // tela. Só a queda do processo encerra o streaming.
          setError(event.message);
          pushLog({ name: "omp", detail: event.message, status: "error" });
          break;
        default:
          break;
      }
    },
    [
      cancelDeltaFrame,
      ensureSessionListed,
      finishTurn,
      flushDeltas,
      pushLog,
      refreshSessions,
      requestTitle,
      scheduleTitleRefresh,
    ],
  );

  useEffect(() => {
    if (!inTauri) {
      return;
    }

    invoke<Environment>("get_environment")
      .then(setEnvironment)
      .catch((reason) => setError(errorText(reason)));

    void refreshRoles();

    void refreshSessions();

    // O OMP sobe junto com o aplicativo: se o evento `ready` chegar antes de a
    // interface montar, buscamos o estado atual para não ficar sem dados.
    invoke<boolean>("omp_is_running", { slot })
      .then(async (running) => {
        if (!running) return;
        setConnected(true);
        setPhase((current) => (current === "stopped" ? "ready" : current));
        await invoke("omp_refresh_state", { slot }).catch(() => undefined);
        await invoke("omp_models", { slot }).catch(() => undefined);
      })
      .catch(() => undefined);

    let unlisten: UnlistenFn | undefined;
    let disposed = false;
    listen<OmpEvent>(CHANNELS[slot], (event) => handleEvent(event.payload)).then(
      (fn) => {
        if (disposed) fn();
        else unlisten = fn;
      },
    );

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [handleEvent, refreshRoles, refreshSessions]);

  // Conversa ativa persistida do projeto. O backend sobe o OMP nela; a
  // interface precisa da identidade para pedir o preview certo.
  useEffect(() => {
    if (!inTauri || !restoreActive) return;
    if (!projectId) {
      setChat(null);
      return;
    }
    let alive = true;
    void invoke<ChatView | null>("chat_active", { projectId })
      .then((active) => {
        if (alive && active) setChat(active);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [projectId, restoreActive]);

  const start = useCallback(
    async (overrideProject?: string | null) => {
      if (!inTauri) return false;
      setError(null);
      setPhase("starting");
      const pid = overrideProject ?? projectRef.current;
      try {
        let current = chatRef.current;
        // Sem conversa em memória, recupera a ativa persistida do projeto:
        // enviar uma mensagem não pode criar outra conversa por cima.
        if (pid && (!current || current.projectId !== pid)) {
          current = await invoke<ChatView | null>("chat_active", {
            projectId: pid,
          }).catch(() => null);
          if (current) setChat(current);
        }
        // Conversa existente: retoma a sessão dela (ou abre o workspace).
        // Sem conversa: cria uma nova, com workspace próprio.
        const result =
          pid && current && current.projectId === pid
            ? await invoke<ChatLaunch>("omp_start", {
                projectId: pid,
                chatId: current.chatId,
                autoApprove,
                slot,
              })
            : await invoke<ChatLaunch>("omp_new_session", {
                projectId: pid,
                autoApprove,
                slot,
              });
        setChat(result.chat);
        setLaunch(result.launch);
        setConnected(true);
        if (result.launch.note) {
          pushLog({
            name: "micahub",
            detail: result.launch.note,
            status: "info",
          });
        }
        return true;
      } catch (reason) {
        const message = errorText(reason);
        setError(message);
        setPhase("error");
        pushLog({ name: "micahub", detail: message, status: "error" });
        return false;
      }
    },
    [autoApprove, pushLog, slot],
  );

  const send = useCallback(
    async (text: string, images: ImageAttachment[] = []) => {
      const trimmed = text.trim();
      // Envio duplicado (Enter repetido, atalho) abriria dois turnos no OMP.
      if ((!trimmed && images.length === 0) || !inTauri || busy.current) return;
      busy.current = true;
      setError(null);
      setSending(true);
      try {
        if (!connected) {
          const started = await start();
          if (!started) return;
        }
        pendingModel.current = modelName;
        const startedAt = Date.now();
        if (!firstMessageRef.current) firstMessageRef.current = trimmed;
        setActivity((prev) =>
          upsertTurnStatus(prev, "running", startedAt),
        );
        turnStartedAt.current = startedAt;
        turnChanges.current = [];
        const live = `live-${++seq.current}`;
        liveId.current = live;
        setMessages((prev) =>
          appendUserTurn(
            prev,
            {
              id: `user-${++seq.current}`,
              role: "user",
              text: trimmed,
              images: images.length > 0 ? images : undefined,
              at: startedAt,
            },
            createLiveMessage(live, modelName, startedAt),
          ),
        );
        await invoke("omp_send", {
          slot,
          message: trimmed,
          images: images.map((image) => ({
            data: image.data,
            mimeType: image.mimeType,
          })),
        });
        // A conversa entra no histórico agora, não só quando o agente
        // terminar: a lista mostra a mensagem recém-enviada e o nome derivado
        // dela. O fim do turno atualiza de novo (título, atividade, posição).
        ensureSessionListed(sessionFileRef.current);
      } catch (reason) {
        const message = errorText(reason);
        setError(message);
        setMessages((prev) => interruptStreaming(prev));
        finishTurn(true);
        pushLog({ name: "micahub", detail: message, status: "error" });
      } finally {
        busy.current = false;
        setSending(false);
      }
    },
    [
      connected,
      finishTurn,
      modelName,
      pushLog,
      ensureSessionListed,
      refreshSessions,
      start,
    ],
  );

  const selectModel = useCallback(
    async (provider: string, modelId: string) => {
      if (!inTauri) return;
      setError(null);
      try {
        await invoke("omp_set_model", {
          slot,
          provider,
          modelId,
          thinkingLevel: null,
          role: null,
        });
        await invoke("omp_refresh_state", { slot });
      } catch (reason) {
        const message = errorText(reason);
        setError(message);
        pushLog({ name: "micahub", detail: message, status: "error" });
      }
    },
    [pushLog],
  );

  /**
   * Define o nível de raciocínio do modelo informado (o OMP guarda um por
   * modelo). Sem modelo explícito, vale para o modelo atual.
   */
  /** Atribui um modelo a um papel do OMP (aplica ao reiniciar a sessão). */
  const setModelRole = useCallback(
    async (role: string, model: string) => {
      if (!inTauri) return;
      setError(null);
      try {
        await invoke("omp_set_model_role", { role, model, slot });
        await refreshRoles();
      } catch (reason) {
        const message = errorText(reason);
        setError(message);
        pushLog({ name: "micahub", detail: message, status: "error" });
      }
    },
    [pushLog, refreshRoles],
  );

  const setThinkingLevel = useCallback(
    async (level: string, provider?: string | null, modelId?: string | null) => {
      if (!inTauri) return;
      setError(null);
      try {
        await invoke("omp_set_thinking_level", {
          slot,
          level,
          provider: provider ?? null,
          modelId: modelId ?? null,
        });
        await invoke("omp_refresh_state", { slot });
        await invoke("omp_model_catalog", { slot }).catch(() => undefined);
      } catch (reason) {
        const message = errorText(reason);
        setError(message);
        pushLog({ name: "micahub", detail: message, status: "error" });
      }
    },
    [pushLog],
  );

  /**
   * Aplica um papel do OMP (`default`, `plan`, `smol`, `slow`, `vision`…) à
   * sessão: usa o modelo atribuído ao papel e o nível gravado nele.
   *
   * O valor vem como `provider/modelo[:nível]`; o modelo é localizado no
   * catálogo para separar provider, id e nível sem adivinhar separadores.
   */
  const selectRole = useCallback(
    async (role: string) => {
      if (!inTauri) return;
      const assignment = roles[role];
      if (!assignment) return;
      setError(null);
      try {
        const entry = catalog.find(
          (item) =>
            assignment === `${item.provider}/${item.id}` ||
            assignment.startsWith(`${item.provider}/${item.id}:`),
        );
        if (!entry) {
          setError(
            `O modelo do papel "${role}" não está disponível agora (${assignment}).`,
          );
          return;
        }
        const level = assignment.startsWith(`${entry.provider}/${entry.id}:`)
          ? assignment.slice(`${entry.provider}/${entry.id}:`.length)
          : null;
        await invoke("omp_set_model", {
          provider: entry.provider,
          modelId: entry.id,
          thinkingLevel: level,
          role,
        });
        await invoke("omp_refresh_state", { slot });
        await invoke("omp_model_catalog", { slot }).catch(() => undefined);
      } catch (reason) {
        const message = errorText(reason);
        setError(message);
        pushLog({ name: "micahub", detail: message, status: "error" });
      }
    },
    [catalog, pushLog, roles],
  );

  /**
   * Reinicia o processo para o OMP reler `models.yml` (stack de modelos).
   *
   * O OMP carrega o arquivo no start e não o recarrega em runtime; por isso a
   * mudança do stack só vale para a sessão viva após este reinício. A conversa
   * é reaberta com `--resume`, então o histórico/contexto não se perde.
   */
  const reloadModels = useCallback(async () => {
    if (!inTauri || !connected) return;
    if (phase === "streaming" || sending) {
      pendingReload.current = true;
      return;
    }
    try {
      const current = chatRef.current;
      const result = session?.sessionFile
        ? await invoke<ChatLaunch>("omp_resume", {
            slot,
            path: session.sessionFile,
            projectId: current?.projectId ?? null,
            chatId: current?.chatId ?? null,
            autoApprove,
            // Aqui o reinício é o objetivo: o OMP só relê `models.yml` ao
            // subir. Sem a flag, a abertura da conversa já ativa seria no-op.
            restart: true,
          })
        : await invoke<ChatLaunch>("omp_start", {
            slot,
            projectId: current?.projectId ?? null,
            chatId: current?.chatId ?? null,
            autoApprove,
          });
      setChat(result.chat);
      setLaunch(result.launch);
      setConnected(true);
      await invoke("omp_refresh_state", { slot }).catch(() => undefined);
      await invoke("omp_models", { slot }).catch(() => undefined);
    } catch (reason) {
      const message = errorText(reason);
      setError(message);
      pushLog({ name: "micahub", detail: message, status: "error" });
    }
  }, [
    autoApprove,
    connected,
    phase,
    pushLog,
    sending,
    session?.sessionFile,
    slot,
  ]);

  useEffect(() => {
    reloadRef.current = reloadModels;
  }, [reloadModels]);

  const abort = useCallback(async () => {
    if (!inTauri) return;
    try {
      await invoke("omp_abort", { slot });
    } catch (reason) {
      setError(errorText(reason));
    }
  }, []);

  const newSession = useCallback(async () => {
    if (!inTauri || phase === "starting") return;
    try {
      // Uma conversa nova é um workspace novo: o processo reinicia nela em vez
      // de continuar no diretório da conversa anterior.
      const result = await invoke<ChatLaunch>("omp_new_session", {
        projectId: projectRef.current,
        autoApprove,
        slot,
      });
      setChat(result.chat);
      setLaunch(result.launch);
      setConnected(true);
      resetTurn();
      setMessages([]);
      setActivity([]);
      setSession(null);
      sessionRef.current = null;
      planTrackingRef.current = NO_PLAN_TRACKING;
      setPlanTracking(NO_PLAN_TRACKING);
      firstMessageRef.current = null;
      await invoke("omp_refresh_state", { slot }).catch(() => undefined);
      await refreshSessions();
    } catch (reason) {
      setError(errorText(reason));
    }
  }, [autoApprove, phase, refreshSessions, resetTurn, slot]);

  /**
   * Reabre uma conversa do histórico do OMP. A conversa é lida do arquivo da
   * sessão (o `--resume` não reenvia as mensagens antigas) e o processo é
   * reiniciado nela, para continuar com todo o contexto.
   */
  const openSession = useCallback(
    async (summary: SessionSummary) => {
      if (!inTauri || resuming) return;
      // Reabrir a conversa que já está neste painel reiniciaria o OMP sobre o
      // mesmo arquivo: o OMP trata a escrita concorrente como conflito e cria
      // uma sessão de continuação, duplicando a conversa no histórico. Abrir
      // a conversa atual é um no-op — mas só com o processo vivo: parado, o
      // clique é o que a reabre.
      if (
        connected &&
        samePath(sessionRef.current?.sessionFile ?? null, summary.path)
      ) {
        return;
      }
      // Mesma proteção para cliques no mesmo tique: `resuming` é estado e
      // ainda vale o valor anterior até o próximo render.
      if (samePath(openingRef.current, summary.path)) return;
      openingRef.current = summary.path;
      setError(null);
      setResuming(summary.path);
      try {
        const history = await invoke<SessionHistory>("omp_session_history", {
          path: summary.path,
          projectId: summary.projectId ?? projectRef.current,
          chatId: summary.chatId ?? null,
        });

        // O OMP aborta ao restaurar uma conversa cujo modelo saiu do catálogo
        // (`SessionModelRestoreError`) — e o processo morre antes do `ready`,
        // deixando o app sem sessão e sem como criar outra. Quando o modelo
        // gravado não está disponível, a abertura usa o modelo atual.
        const fallback = resumeModelFallback(history.model, models, {
          provider: sessionRef.current?.provider ?? null,
          id: sessionRef.current?.model ?? null,
        });

        const result = await invoke<ChatLaunch>("omp_resume", {
          slot,
          path: history.path,
          projectId: summary.projectId ?? projectRef.current,
          chatId: summary.chatId ?? null,
          autoApprove,
          model: fallback?.ref ?? null,
        });

        if (fallback) {
          pushLog({
            name: "micahub",
            detail: `O modelo ${history.model} não está mais disponível; a conversa foi aberta com ${fallback.label}.`,
            status: "info",
          });
        }

        resetTurn();
        // Conversa reaberta: o título já existe (ou será gerado a partir da
        // primeira mensagem dela).
        firstMessageRef.current =
          history.messages.find((message) => message.role === "user")?.text ??
          null;
        // Só depois do processo subir: se a abertura falhar, a conversa
        // anterior continua na tela em vez de virar um histórico órfão.
        setMessages(
          historyMessages(history.messages, (provider, model) =>
            modelLabelFor(models, provider, model),
          ),
        );
        setActivity([]);
        setChat(result.chat);
        setLaunch(result.launch);
        setConnected(true);
        await invoke("omp_refresh_state", { slot }).catch(() => undefined);
        await invoke("omp_models", { slot }).catch(() => undefined);
        await refreshSessions();
      } catch (reason) {
        const message = errorText(reason);
        setError(message);
        pushLog({ name: "micahub", detail: message, status: "error" });
      } finally {
        openingRef.current = null;
        setResuming(null);
      }
    },
    [
      autoApprove,
      connected,
      models,
      pushLog,
      refreshSessions,
      resuming,
      resetTurn,
    ],
  );

  const stop = useCallback(async () => {
    if (!inTauri) return;
    try {
      await invoke("omp_stop", { slot });
      setConnected(false);
      setPhase("stopped");
    } catch (reason) {
      setError(errorText(reason));
    }
  }, []);

  /** Reinicia o processo em um contexto novo (troca de projeto). */
  const reconnect = useCallback(
    async (nextProject?: string | null) => {
      await stop();
      resetTurn();
      setMessages([]);
      setActivity([]);
      // A conversa anterior continua no disco, mas deixa de ser a ativa: o
      // novo processo abre um workspace novo no projeto escolhido.
      chatRef.current = null;
      setChat(null);
      setSession(null);
      sessionRef.current = null;
      planTrackingRef.current = NO_PLAN_TRACKING;
      setPlanTracking(NO_PLAN_TRACKING);
      await start(nextProject);
    },
    [resetTurn, start, stop],
  );

  /** Persiste a preferência de preview no workspace da conversa. */
  const setPreviewDismissed = useCallback(
    async (dismissed: boolean) => {
      const current = chatRef.current;
      if (!inTauri || !current) return;
      try {
        const next = await invoke<ChatView>("chat_set_preview_dismissed", {
          projectId: current.projectId,
          chatId: current.chatId,
          dismissed,
        });
        setChat(next);
      } catch (reason) {
        setError(errorText(reason));
      }
    },
    [],
  );

  const dismissError = useCallback(() => setError(null), []);

  return {
    phase,
    connected,
    session,
    chat,
    models,
    catalog,
    roles,
    modelName,
    messages,
    activity,
    environment,
    launch,
    autoApprove,
    setAutoApprove,
    error,
    sending,
    /** Quantos turnos terminaram nesta sessão. */
    turnCount,
    /** Plano restante de um turno interrompido: não está mais em execução. */
    planStale: planIsStale(planTracking),
    sessions,
    resuming,
    start,
    send,
    selectModel,
    selectRole,
    reloadModels,
    setThinkingLevel,
    setModelRole,
    refreshRoles,
    abort,
    newSession,
    openSession,
    refreshSessions,
    setSessionsScope,
    stop,
    reconnect,
    setPreviewDismissed,
    dismissError,
  };
}
