import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { patchActivity, upsertActivity } from "../lib/activity";
import {
  applyDeltas,
  appendUserTurn,
  createLiveMessage,
  dropEmptyLive,
  finalizeLive,
  interruptStreaming,
  settleTurn,
  type DeltaBatch,
} from "../lib/conversation";
import type {
  ActivityEntry,
  ChatMessage,
  Environment,
  FileChange,
  Launch,
  ModelEntry,
  ModelInfo,
  OmpEvent,
  RunStatus,
  SessionHistory,
  SessionInfo,
  SessionSummary,
} from "../types";

const EVENT_NAME = "omp://event";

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
export function useOmpSession() {
  const [phase, setPhase] = useState<RunStatus>("stopped");
  const [connected, setConnected] = useState(false);
  const [session, setSession] = useState<SessionInfo | null>(null);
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
  // Trava de envio: um segundo Enter (ou um atalho) não abre outro turno.
  const busy = useRef(false);
  const seq = useRef(0);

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

  const refreshRoles = useCallback(async () => {
    if (!inTauri) return;
    try {
      setRoles(await invoke<Record<string, string>>("omp_model_roles"));
    } catch {
      // Papéis são complementares: sem eles a interface continua utilizável.
    }
  }, []);

  const modelName = useMemo(() => {
    const current =
      models.find(
        (model) =>
          model.id === session?.model && model.provider === session?.provider,
      ) ?? models.find((model) => model.id === session?.model);
    return current?.name ?? session?.model ?? null;
  }, [models, session?.model, session?.provider]);

  // Diretório cujo histórico está em foco: cada projeto vê só o seu.
  const sessionsScope = useRef<string | null>(null);
  const scopeReady = useRef(false);

  const refreshSessions = useCallback(async () => {
    if (!inTauri) return;
    try {
      setSessions(
        await invoke<SessionSummary[]>("omp_sessions", {
          cwd: sessionsScope.current,
        }),
      );
    } catch {
      // Histórico é complementar: uma falha de leitura não interrompe a conversa.
    }
  }, []);

  /**
   * Define o diretório de trabalho em foco e recarrega o histórico dele. O
   * backend já devolve apenas as conversas daquele diretório.
   */
  const setSessionsScope = useCallback(
    (cwd: string | null) => {
      const normalized = cwd && cwd.trim().length > 0 ? cwd : null;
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

  /** Fecha o turno: grava duração e arquivos alterados na resposta do turno. */
  const finishTurn = useCallback((aborted: boolean) => {
    const started = turnStartedAt.current;
    const changes = turnChanges.current;
    turnStartedAt.current = null;
    turnChanges.current = [];
    if (started === null) return;

    setMessages((prev) =>
      settleTurn(prev, {
        workedMs: Date.now() - started,
        changes,
        aborted,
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
          break;
        case "ready":
          setConnected(true);
          break;
        case "sessionInfo":
          setSession(event.session);
          break;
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
          setActivity((prev) =>
            upsertActivity(prev, {
              id: event.id,
              kind: "tool",
              name: event.name,
              label: event.label,
              category: event.category,
              detail: event.detail,
              status: "running",
              startedAt: now,
            }),
          );
          break;
        }
        case "toolUpdate":
          setActivity((prev) =>
            patchActivity(prev, event.id, { preview: event.preview }),
          );
          break;
        case "toolEnd":
          setActivity((prev) =>
            patchActivity(prev, event.id, {
              status: event.isError ? "error" : "done",
              preview: event.preview || undefined,
              endedAt: Date.now(),
            }),
          );
          break;
        case "fileChange":
          turnChanges.current.push(event.change);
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
          }
          finishTurn(event.status === "aborted");
          // A conversa acabou de ser gravada: a lista do histórico muda de
          // título, posição e, na primeira mensagem, passa a existir.
          void refreshSessions();
          break;
        }
        case "exited":
          setConnected(false);
          // Sem `prompt_result` o turno não fecha sozinho: encerra a bolha ao
          // vivo para a interface não ficar "escrevendo" para sempre.
          cancelDeltaFrame();
          liveId.current = null;
          setMessages((prev) => interruptStreaming(prev));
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
    [cancelDeltaFrame, finishTurn, flushDeltas, pushLog, refreshSessions],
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
    invoke<boolean>("omp_is_running")
      .then(async (running) => {
        if (!running) return;
        setConnected(true);
        setPhase((current) => (current === "stopped" ? "ready" : current));
        await invoke("omp_refresh_state").catch(() => undefined);
        await invoke("omp_models").catch(() => undefined);
      })
      .catch(() => undefined);

    let unlisten: UnlistenFn | undefined;
    let disposed = false;
    listen<OmpEvent>(EVENT_NAME, (event) => handleEvent(event.payload)).then(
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

  const start = useCallback(async () => {
    if (!inTauri) return false;
    setError(null);
    setPhase("starting");
    try {
      const result = await invoke<Launch>("omp_start", { autoApprove });
      setLaunch(result);
      setConnected(true);
      if (result.note) {
        pushLog({ name: "micahub", detail: result.note, status: "info" });
      }
      return true;
    } catch (reason) {
      const message = errorText(reason);
      setError(message);
      setPhase("error");
      pushLog({ name: "micahub", detail: message, status: "error" });
      return false;
    }
  }, [autoApprove, pushLog]);

  const send = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      // Envio duplicado (Enter repetido, atalho) abriria dois turnos no OMP.
      if (!trimmed || !inTauri || busy.current) return;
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
              at: startedAt,
            },
            createLiveMessage(live, modelName, startedAt),
          ),
        );
        await invoke("omp_send", { message: trimmed });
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
    [connected, finishTurn, modelName, pushLog, start],
  );

  const selectModel = useCallback(
    async (provider: string, modelId: string) => {
      if (!inTauri) return;
      setError(null);
      try {
        await invoke("omp_set_model", {
          provider,
          modelId,
          thinkingLevel: null,
          role: null,
        });
        await invoke("omp_refresh_state");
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
        await invoke("omp_set_model_role", { role, model });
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
          level,
          provider: provider ?? null,
          modelId: modelId ?? null,
        });
        await invoke("omp_refresh_state");
        await invoke("omp_model_catalog").catch(() => undefined);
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
        await invoke("omp_refresh_state");
        await invoke("omp_model_catalog").catch(() => undefined);
      } catch (reason) {
        const message = errorText(reason);
        setError(message);
        pushLog({ name: "micahub", detail: message, status: "error" });
      }
    },
    [catalog, pushLog, roles],
  );

  const abort = useCallback(async () => {
    if (!inTauri) return;
    try {
      await invoke("omp_abort");
    } catch (reason) {
      setError(errorText(reason));
    }
  }, []);

  const newSession = useCallback(async () => {
    if (!inTauri) return;
    try {
      await invoke("omp_new_session");
      resetTurn();
      setMessages([]);
      setActivity([]);
      setSession(null);
      await invoke("omp_refresh_state");
      await refreshSessions();
    } catch (reason) {
      setError(errorText(reason));
    }
  }, [refreshSessions, resetTurn]);

  /**
   * Reabre uma conversa do histórico do OMP. A conversa é lida do arquivo da
   * sessão (o `--resume` não reenvia as mensagens antigas) e o processo é
   * reiniciado nela, para continuar com todo o contexto.
   */
  const openSession = useCallback(
    async (summary: SessionSummary) => {
      if (!inTauri || resuming) return;
      setError(null);
      setResuming(summary.path);
      try {
        const history = await invoke<SessionHistory>("omp_session_history", {
          path: summary.path,
        });

        resetTurn();
        setMessages(
          history.messages.map((message, index) => ({
            id: `history-${message.id}-${index}`,
            role: message.role === "user" ? "user" : "assistant",
            text: message.text,
            thinking: message.thinking,
            model:
              message.role === "user"
                ? null
                : modelLabelFor(models, message.provider, message.model),
            streaming: false,
            at: message.at ? Date.parse(message.at) || Date.now() : Date.now(),
          })),
        );
        setActivity([]);

        const launch = await invoke<Launch>("omp_resume", {
          path: history.path,
          cwd: history.cwd,
          autoApprove,
        });
        setLaunch(launch);
        setConnected(true);
        await invoke("omp_refresh_state").catch(() => undefined);
        await invoke("omp_models").catch(() => undefined);
        await refreshSessions();
      } catch (reason) {
        const message = errorText(reason);
        setError(message);
        pushLog({ name: "micahub", detail: message, status: "error" });
      } finally {
        setResuming(null);
      }
    },
    [autoApprove, models, pushLog, refreshSessions, resuming, resetTurn],
  );

  const stop = useCallback(async () => {
    if (!inTauri) return;
    try {
      await invoke("omp_stop");
      setConnected(false);
      setPhase("stopped");
    } catch (reason) {
      setError(errorText(reason));
    }
  }, []);

  /** Reinicia o processo em um contexto novo (troca de projeto). */
  const reconnect = useCallback(async () => {
    await stop();
    resetTurn();
    setMessages([]);
    setActivity([]);
    // A sessão anterior continua no disco, mas deixa de ser a ativa: o novo
    // processo abre outra, no diretório do projeto escolhido.
    setSession(null);
    await start();
  }, [resetTurn, start, stop]);

  const dismissError = useCallback(() => setError(null), []);

  return {
    phase,
    connected,
    session,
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
    sessions,
    resuming,
    start,
    send,
    selectModel,
    selectRole,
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
    dismissError,
  };
}
