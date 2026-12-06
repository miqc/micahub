import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { PREVIEW_WIDTH, PreviewPanel } from "./components/PreviewPanel";
import { Composer } from "./components/Composer";
import { Conversation } from "./components/Conversation";
import { Rail } from "./components/Rail";
import { Sidebar } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import { TodoBar } from "./components/TodoBar";
import { UsagePanel } from "./components/UsagePanel";
import { SettingsPanel } from "./components/SettingsPanel";
import { ModelsPanel } from "./components/ModelsPanel";
import { LivePane } from "./components/LivePane";
import { PaneHeader, Splitter } from "./components/SplitView";
import { Welcome } from "./components/Welcome";
import { Icon } from "./components/icons";
import { ProjectSwitcher } from "./components/ProjectSwitcher";
import { AgentStatus, type AgentPhase } from "./components/AgentStatus";
import { Onboarding } from "./components/onboarding/Onboarding";
import { basename, samePath } from "./lib/paths";
import { isPreviewable } from "./lib/files";
import type { TurnFile } from "./types";
import { fadeIn, fadeUp } from "./lib/motion";
import { useChatLibrary } from "./hooks/useChatLibrary";
import { useProjects } from "./hooks/useProjects";
import { useModelCost } from "./hooks/useModelCost";
import { useModels } from "./hooks/useModels";
import { inTauri, useOmpSession } from "./hooks/useOmpSession";
import { usePreview } from "./hooks/usePreview";
import { useSidebarWidth } from "./hooks/useSidebarWidth";
import { useOnboarding } from "./hooks/useOnboarding";

import type { SessionSummary } from "./types";

function App() {
  const projects = useProjects();
  const projectId = projects.active?.id ?? null;
  const omp = useOmpSession(projectId);
  /**
   * Segunda sessão viva.
   *
   * O hook fica aqui, não dentro do painel: assim o processo do OMP continua
   * rodando mesmo quando o painel sai da tela (outra aba, modo foco, split
   * fechado). Desmontar o painel não pode interromper o agente.
   */
  const side = useOmpSession(projectId, 1, false);
  const library = useChatLibrary();
  const models = useModels();
  // Configuração inicial: camada sobre a interface, só na primeira abertura.
  const onboarding = useOnboarding();
  // Painel direito: cada conversa tem o próprio preview. A visibilidade é
  // derivada da conversa ativa + preferência persistida no workspace; nunca
  // acumulada. "Espiar" abre o painel manualmente e não é persistido.
  const [peeking, setPeeking] = useState<string | null>(null);
  // Largura do painel direito: persistida só na sessão, como os demais
  // ajustes de layout (ordem dos painéis, divisão do split).
  const [previewWidth, setPreviewWidth] = useState(PREVIEW_WIDTH);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // Largura do histórico: arrastável na borda e persistida entre execuções.
  const sidebar = useSidebarWidth();
  // Área principal: conversa, uso, modelos ou configurações. A lateral segue acessível.
  const [view, setView] = useState<"chat" | "usage" | "models" | "settings">(
    "chat",
  );
  // Conversa aberta ao lado (somente leitura) e ordem dos painéis. Trocar de
  // lado é o que o arrasto do cabeçalho faz, como grupos de editores.
  const [beside, setBeside] = useState<SessionSummary | null>(null);
  const [liveFirst, setLiveFirst] = useState(true);
  const [splitRatio, setSplitRatio] = useState(0.5);
  // Ref, não estado: o `drop` chega no mesmo gesto do `dragstart`, antes de
  // qualquer re-render — ler o estado ali devolveria o valor antigo.
  const dragSource = useRef<"live" | "beside" | null>(null);
  const panesRef = useRef<HTMLDivElement | null>(null);
  // Caminho já pedido ao slot 1: evita reiniciar o processo a cada render.
  const sideRequested = useRef<string | null>(null);
  const usageOpen = view === "usage";
  const modelsOpen = view === "models";
  const settingsOpen = view === "settings";
  // Papel escolhido no composer. O OMP não informa o papel ativo em
  // `get_state`, então guardamos a escolha; trocar de modelo a descarta.
  const [activeRole, setActiveRole] = useState<string | null>(null);
  const streaming = omp.phase === "streaming";
  // Plano que sobrou de um turno interrompido não conta como execução.
  const planLive = streaming && !omp.planStale;

  // Stack do MicaHub: o seletor do chat só mostra o que está nele. Enquanto o
  // catálogo ainda não carregou, mantém a lista do OMP para não piscar vazio.
  const stackKey = models.state?.stack.join("\u0000") ?? null;
  const stackSet = useMemo(
    () => new Set(models.state?.stack ?? []),
    [stackKey],
  );
  const chatModels = useMemo(
    () =>
      models.state
        ? omp.models.filter((model) => stackSet.has(model.id))
        : omp.models,
    [models.state, omp.models, stackSet],
  );

  const currentModel =
    omp.models.find(
      (model) =>
        model.id === omp.session?.model &&
        model.provider === omp.session?.provider,
    ) ?? omp.models.find((model) => model.id === omp.session?.model);
  const modelLabel = currentModel?.name ?? omp.session?.model ?? null;
  const selectedModel = currentModel
    ? `${currentModel.provider}::${currentModel.id}`
    : "";
  // Diretório que o processo do OMP está usando de fato: o workspace da
  // conversa. A interface não assume que ele é a raiz do projeto.
  const actualCwd = omp.launch?.workingDirectory ?? null;
  // Sem projeto, o OMP roda na pasta padrão do ambiente (modo avulso).
  const fallbackCwd = omp.environment?.workingDirectory ?? null;
  // Chave da conversa: a identidade persistente do chat, não o arquivo de
  // sessão nem o diretório.
  const chatId = omp.chat?.chatId ?? null;
  const chatKey = chatId;
  // O hook fica aqui (e não no painel) para o rail saber se a conversa tem
  // preview mesmo com o painel fechado; o painel só desenha o que ele devolve.
  const preview = usePreview(projectId, chatId);

  // O preview pertence a esta conversa quando os identificadores batem. Um
  // evento atrasado de outro chat nunca abre o painel.
  const ownsPreview =
    preview.state.status !== "empty" &&
    preview.state.chatId === chatId &&
    (!projectId || preview.state.projectId === projectId);
  const previewOpen = ownsPreview
    ? !(omp.chat?.previewDismissed ?? false) || peeking === chatKey
    : peeking === chatKey;

  /** Fechar/abrir pelo usuário. Na conversa dona a escolha é persistida. */
  const togglePreview = () => {
    if (!ownsPreview) {
      setPeeking((current) => (current === chatKey ? null : chatKey));
      return;
    }
    if (previewOpen) {
      setPeeking(null);
      void omp.setPreviewDismissed(true);
    } else {
      void omp.setPreviewDismissed(false);
    }
  };

  // Cada projeto tem seu histórico: o backend lista a raiz e os workspaces.
  useEffect(() => {
    omp.setSessionsScope(projectId);
  }, [projectId, omp.setSessionsScope]);

  // Fim de turno: o backend já sincronizou o workspace e reivindicou o
  // documento produzido; esta leitura garante que o painel reflita o estado
  // mesmo que o evento tenha chegado antes de a conversa estar definida.
  useEffect(() => {
    if (omp.turnCount === 0) return;
    void preview.sync();
  }, [omp.turnCount, preview.sync]);

  // Abrir o painel também sincroniza: ele pode ter sido fechado durante um
  // turno e o último estado recebido ter sido o vazio.
  useEffect(() => {
    if (!previewOpen) return;
    void preview.sync();
  }, [previewOpen, preview.sync]);

  const visibleSessions = omp.sessions;

  // Em janelas estreitas o histórico ao lado da conversa não cabe: a coluna
  // recolhe sozinha ao cruzar o limite e nunca reabre sozinha — se o usuário
  // a abrir nessa largura, a escolha dele prevalece até o limite ser cruzado
  // de novo.
  useEffect(() => {
    const narrow = () => window.innerWidth < 900;
    let wasNarrow = narrow();
    if (wasNarrow) setSidebarOpen(false);
    const onResize = () => {
      const now = narrow();
      if (now && !wasNarrow) setSidebarOpen(false);
      wasNarrow = now;
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  /**
   * Troca de projeto: o processo é reiniciado no diretório do projeto e a
   * conversa visível começa vazia. Nenhum arquivo de sessão é alterado, então
   * o histórico do projeto anterior continua intacto.
   */
  const switchProject = async (id: string) => {
    // Encerrar o processo no meio de um turno mataria ferramentas em execução.
    if (streaming || projects.busy) return;
    const next = await projects.activate(id);
    if (!next) return;
    await omp.reconnect(id);
  };

  const pickProject = async () => {
    if (streaming) return;
    const next = await projects.pickAndAdd();
    if (!next) return;
    await omp.reconnect(next.activeId);
  };

  /** Volta ao diretório padrão do OMP (sem projeto ativo). */
  const useDefaultProject = async () => {
    if (streaming || projects.busy || !projects.active) return;
    const next = await projects.deactivate();
    if (!next) return;
    await omp.reconnect(null);
  };

  const removeProject = async (id: string) => {
    const wasActive = projects.active?.id === id;
    const next = await projects.remove(id);
    if (!next || !wasActive) return;
    // Sem projeto ativo o agente volta ao diretório padrão do ambiente.
    await omp.reconnect(null);
  };

  const openSession = async (summary: Parameters<typeof omp.openSession>[0]) => {
    // A mesma conversa não pode ficar dos dois lados: o painel ao lado fecha.
    if (beside && samePath(beside.path, summary.path)) setBeside(null);
    // Fechar o painel não encerra o processo dele — ele continua com o arquivo
    // da sessão aberto. Abrir a mesma conversa aqui com aquele processo vivo
    // faria o OMP criar uma continuação (a conversa apareceria duas vezes).
    if (samePath(side.session?.sessionFile ?? null, summary.path)) {
      await side.stop();
      sideRequested.current = null;
    }
    await omp.openSession(summary);
    // Abrir uma conversa de outro workspace deixa o projeto coerente com ela.
    // Sem reiniciar o OMP: o processo já subiu no diretório da conversa, e um
    // `reconnect` aqui mataria a sessão recém-aberta e abriria outra vazia.
    const owner = summary.projectId
      ? projects.items.find((item) => item.id === summary.projectId)
      : projects.items.find((item) => samePath(item.path, summary.cwd));
    if (owner && owner.id !== projects.active?.id) {
      await projects.activate(owner.id);
    }
  };
  // Contexto usado: a razão tokens/janela é inequívoca; `percent` do OMP é o
  // plano B quando a janela não é informada.
  const contextUsed =
    omp.session?.contextWindow && omp.session.contextTokens != null
      ? (omp.session.contextTokens / omp.session.contextWindow) * 100
      : (omp.session?.contextPercent ?? null);

  // Custo de hoje do modelo em uso, recalculado a cada turno encerrado.
  const modelCost = useModelCost(omp.session?.model ?? null, omp.turnCount);

  const hasConversation = omp.messages.length > 0;

  // Nome da conversa ativa no cabeçalho do painel (só no modo dividido).
  const liveTitle =
    omp.sessions.find((item) =>
      samePath(item.path, omp.session?.sessionFile ?? null),
    )?.title ?? "Conversa atual";

  /**
   * Carrega a conversa escolhida na sessão secundária.
   *
   * Fica fora do painel de propósito: fechar o painel não encerra o processo,
   * e reabrir a mesma conversa não reinicia o que está rodando.
   */
  useEffect(() => {
    if (!beside) return;
    if (sideRequested.current === beside.path) return;
    if (samePath(side.session?.sessionFile ?? null, beside.path)) return;
    sideRequested.current = beside.path;
    void side.openSession(beside);
  }, [beside, side]);

  /** Props de arrasto de um painel: soltar no outro troca os lados. */
  const dragProps = (pane: "live" | "beside") => ({
    onDragStart: () => {
      dragSource.current = pane;
    },
    onDragEnd: () => {
      dragSource.current = null;
    },
    onDrop: () => {
      if (dragSource.current && dragSource.current !== pane) {
        setLiveFirst((value) => !value);
      }
      dragSource.current = null;
    },
  });

  const reloadChatModels = async () => {
    await Promise.all([
      omp.reloadModels(),
      side.connected ? side.reloadModels() : Promise.resolve(),
    ]);
  };

  const toggleModel = async (id: string) => {
    const next = await models.toggle(id);
    if (!next) return;
    // O OMP lê os modelos no start: reinicia com --resume para o stack valer
    // já na sessão viva, dos dois painéis.
    await reloadChatModels();
  };

  // O modelo atual pode ter saído do stack: troca para o primeiro disponível
  // para o seletor e a sessão não ficarem num modelo fora do stack.
  useEffect(() => {
    if (!models.state || models.state.stack.length === 0) return;
    if (!omp.connected || streaming) return;
    const current = omp.session?.model;
    if (!current || stackSet.has(current)) return;
    const next = chatModels[0];
    if (next) void omp.selectModel(next.provider, next.id);
  }, [
    chatModels,
    models.state,
    omp.connected,
    omp.selectModel,
    omp.session?.model,
    stackSet,
    streaming,
  ]);

  // Fase do turno quando nenhuma ferramenta está rodando: o status acima do
  // campo de digitação acompanha o que o agente está fazendo de fato.
  const liveMessage = omp.messages[omp.messages.length - 1];
  const agentActive = streaming || omp.sending;
  const agentPhase: AgentPhase = liveMessage?.text.trim()
    ? "writing"
    : liveMessage?.thinking?.trim()
      ? "thinking"
      : "waiting";
  const turnStartedAt = liveMessage?.role === "assistant" ? liveMessage.at : null;

  /**
   * Abre um arquivo gerado pelo agente no Preview desta conversa.
   *
   * O caminho relativo ao workspace vem do backend; o Preview resolve o resto
   * (entrada, espelho, revisão). Arquivos que ele não renderiza não chegam
   * aqui — o cartão deles é informativo.
   */
  const openWorkspaceFile = async (file: TurnFile) => {
    if (!isPreviewable(file.rel)) return;
    await preview.setEntry(file.rel);
    // Abrir um arquivo é um pedido explícito: o painel volta, mesmo que o
    // usuário o tenha fechado antes nesta conversa.
    if (omp.chat?.previewDismissed) void omp.setPreviewDismissed(false);
    setPeeking(null);
  };

  const composer = (
    <>
      {/* Plano fixado acima do campo, como no OMP: acompanhamento imediato. */}
      <TodoBar phases={omp.session?.todos ?? []} running={planLive} />
      <Composer
        disabled={!inTauri}
        streaming={streaming}
        status={
          <AgentStatus
            entries={omp.activity}
            active={agentActive}
            phase={agentPhase}
            startedAt={turnStartedAt}
          />
        }
        models={chatModels}
        catalog={omp.catalog}
        roles={omp.roles}
        selectedModel={selectedModel}
        thinkingLevel={omp.session?.thinkingLevel ?? null}
        thinkingLevels={omp.session?.thinkingLevels ?? []}
        contextUsed={contextUsed}
        dailyCost={modelCost.cost}
        onSend={(text, images) => void omp.send(text, images)}
        onAbort={() => void omp.abort()}
        onSelectModel={(provider, modelId) => {
        // Modelo escolhido à mão não pertence a um papel explícito.
        setActiveRole(null);
        void omp.selectModel(provider, modelId);
        }}
        activeRole={activeRole}
        onSelectRole={(role) => {
        setActiveRole(role);
        void omp.selectRole(role);
        }}
        onAssignRole={(role, model) => void omp.setModelRole(role, model)}
        onSelectThinking={(level) =>
        void omp.setThinkingLevel(
        level,
        currentModel?.provider ?? null,
        currentModel?.id ?? null,
        )
        }
      />
    </>
  );

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-full min-h-0 flex-col bg-ink-950 text-mist-100">
        <TitleBar
          title={modelLabel}
          context={projects.active?.name ?? (actualCwd ? basename(actualCwd) : null)}
        />

        <div className="flex min-h-0 flex-1">
          <Rail
            phase={omp.phase}
            connected={omp.connected}
            previewOpen={previewOpen}
            previewAvailable={
              preview.state.status !== "empty" &&
              preview.state.chatId === chatId
            }
            onTogglePreview={togglePreview}
            onNewSession={() => void omp.newSession()}
            onOpenChat={() => setView("chat")}
            onStart={() => void omp.start()}
            usageOpen={usageOpen}
            onOpenUsage={() =>
              setView((current) => (current === "usage" ? "chat" : "usage"))
            }
            modelsOpen={modelsOpen}
            onOpenModels={() =>
              setView((current) => (current === "models" ? "chat" : "models"))
            }
            splitOpen={beside !== null}
            splitAvailable={side.session !== null}
            onToggleSplit={() => {
              if (beside) {
                setBeside(null);
                return;
              }
              // Reabre a sessão que já está viva: sem reiniciar o processo.
              const path = side.session?.sessionFile ?? null;
              const summary = omp.sessions.find((item) =>
                samePath(item.path, path ?? ""),
              );
              if (summary) setBeside(summary);
            }}
            settingsOpen={settingsOpen}
            onOpenSettings={() =>
              setView((current) => (current === "settings" ? "chat" : "settings"))
            }
            sidebarOpen={sidebarOpen}
            onToggleSidebar={() => setSidebarOpen((value) => !value)}
          />

          <Sidebar
            connected={omp.connected}
            open={sidebarOpen}
            width={sidebar.width}
            onWidthChange={sidebar.setWidth}
            onToggleOpen={() => setSidebarOpen((value) => !value)}
            activePath={omp.session?.sessionFile ?? null}
            projectSwitcher={
              <ProjectSwitcher
                items={projects.items}
                active={projects.active}
                fallbackCwd={fallbackCwd}
                actualCwd={projects.active?.path ?? actualCwd}
                busy={projects.busy}
                disabled={streaming}
                onPick={() => void pickProject()}
                onSwitch={(id) => void switchProject(id)}
                onRemove={(id) => void removeProject(id)}
                onAdopt={() => {
                  if (projects.active) void switchProject(projects.active.id);
                }}
                onUseDefault={() => {
                  if (!projects.active) return;
                  void useDefaultProject();
                }}
              />
            }
            sessions={visibleSessions}
            categories={library.categories}
            error={library.error}
            onDismissError={library.dismissError}
            resuming={omp.resuming}
            onNewSession={() => void omp.newSession()}
            onOpenSession={(summary) => void openSession(summary)}
            backgroundPath={side.session?.sessionFile ?? null}
            backgroundBusy={side.phase === "streaming"}
            busyPath={
              streaming
                ? (omp.session?.sessionFile ?? null)
                : side.phase === "streaming"
                  ? (side.session?.sessionFile ?? null)
                  : null
            }
            onOpenBeside={(summary) => {
              // Mesma conversa do painel ativo não vira cópia de si mesma.
              if (samePath(summary.path, omp.session?.sessionFile ?? null)) return;
              setBeside(summary);
            }}
            onRenameSession={(summary, title) =>
              library.renameSession(summary.path, title)
            }
            onDeleteSession={async (summary) => {
              // Painel que está nela precisa sair antes: no Windows o arquivo
              // em uso pelo processo do OMP não pode ser excluído.
              if (samePath(summary.path, omp.session?.sessionFile ?? null)) {
                await omp.newSession();
              }
              if (samePath(summary.path, beside?.path ?? null)) {
                setBeside(null);
                await side.newSession();
              }
              if (
                !(await library.deleteSession(
                  summary.path,
                  summary.projectId ?? projectId,
                ))
              )
                return;
              await omp.refreshSessions();
            }}
            onMoveSession={async (summary, category) => {
              if (await library.setCategory(summary.path, category)) {
                await omp.refreshSessions();
              }
            }}
            onPinSession={async (summary) => {
              // O estado vem do próprio resumo: fixar é o inverso do atual.
              if (await library.setPinned(summary.path, !summary.pinned)) {
                await omp.refreshSessions();
              }
            }}
            onCreateCategory={(name) => library.createCategory(name)}
            onRenameCategory={(id, name) => library.renameCategory(id, name)}
            onDeleteCategory={async (id) => {
              // As conversas da categoria voltam ao agrupamento por data.
              if (!(await library.deleteCategory(id))) return false;
              await omp.refreshSessions();
              return true;
            }}
          />

          <main className="flex min-w-0 flex-1 flex-col bg-ink-950">
            <AnimatePresence initial={false}>
              {!inTauri ? (
                <motion.div
                  key="preview-note"
                  variants={fadeIn}
                  initial="hidden"
                  animate="show"
                  exit="exit"
                  className="flex shrink-0 items-center gap-2 border-b border-amber-400/15 bg-amber-400/[0.06] px-4 py-2 text-[11.5px] text-amber-200/90"
                >
                  <Icon name="warning" size={12} className="shrink-0" />
                  Pré-visualização no navegador. Abra o MicaHub no desktop para
                  conectar ao OMP.
                </motion.div>
              ) : null}

              {projects.error ? (
                <div className="mx-4 mt-3 flex items-start gap-3 rounded-card border border-amber-400/25 bg-amber-400/[0.06] px-3 py-2.5">
                  <Icon
                    name="warning"
                    size={13}
                    className="mt-0.5 shrink-0 text-amber-300/90"
                  />
                  <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[11.5px] leading-5 text-amber-200/90">
                    {projects.error}
                  </p>
                  <button
                    type="button"
                    aria-label="Fechar aviso de projeto"
                    onClick={projects.dismissError}
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-mist-400 transition-colors hover:bg-white/[0.06] hover:text-mist-100"
                  >
                    <Icon name="close" size={11} />
                  </button>
                </div>
              ) : null}

              {omp.error ? (
                <motion.div
                  key="error"
                  layout
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                  className="overflow-hidden"
                >
                  <div className="mx-4 mt-3 flex items-start gap-3 rounded-card border border-red-400/20 bg-red-400/[0.06] px-3 py-2.5">
                    <Icon
                      name="warning"
                      size={13}
                      className="mt-0.5 shrink-0 text-red-300/90"
                    />
                    <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[11.5px] leading-5 text-red-200/90">
                      {omp.error}
                    </p>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {omp.phase === "error" ? (
                        <button
                          type="button"
                          onClick={() => void omp.start()}
                          className="rounded-md border border-white/[0.1] px-2 py-1 text-[11px] text-mist-200 transition-colors hover:border-white/[0.18] hover:bg-white/[0.05] hover:text-mist-100"
                        >
                          Tentar novamente
                        </button>
                      ) : null}
                      <button
                        type="button"
                        aria-label="Fechar aviso"
                        onClick={omp.dismissError}
                        className="flex h-6 w-6 items-center justify-center rounded-md text-mist-400 transition-colors hover:bg-white/[0.06] hover:text-mist-100"
                      >
                        <Icon name="close" size={11} />
                      </button>
                    </div>
                  </div>
                </motion.div>
              ) : null}
            </AnimatePresence>

            {/* Home e conversa ocupam o mesmo espaço: a troca é um fade curto,
                não um remonte visível da tela inteira. */}
            <AnimatePresence initial={false} mode="wait">
              {usageOpen ? (
                <motion.div
                  key="usage"
                  variants={fadeIn}
                  initial="hidden"
                  animate="show"
                  exit="exit"
                  className="flex min-h-0 flex-1 flex-col"
                >
                  <UsagePanel
                    onClose={() => setView("chat")}
                    onOpenSettings={() => setView("settings")}
                  />
                </motion.div>
              ) : modelsOpen ? (
                <motion.div
                  key="models"
                  variants={fadeIn}
                  initial="hidden"
                  animate="show"
                  exit="exit"
                  className="flex min-h-0 flex-1 flex-col"
                >
                  <ModelsPanel
                    models={models}
                    streaming={streaming}
                    onToggle={(id) => void toggleModel(id)}
                    onClose={() => setView("chat")}
                  />
                </motion.div>
              ) : settingsOpen ? (
                <motion.div
                  key="settings"
                  variants={fadeIn}
                  initial="hidden"
                  animate="show"
                  exit="exit"
                  className="flex min-h-0 flex-1 flex-col"
                >
                  <SettingsPanel onClose={() => setView("chat")} />
                </motion.div>
              ) : beside ? (
                <motion.div
                  key="split"
                  variants={fadeIn}
                  initial="hidden"
                  animate="show"
                  exit="exit"
                  ref={panesRef}
                  className="flex min-h-0 flex-1"
                >
                  {(liveFirst ? ["live", "beside"] : ["beside", "live"]).map(
                    (pane, index) => (
                      <Fragment key={pane}>
                        <div
                          style={{
                            flexGrow: index === 0 ? splitRatio : 1 - splitRatio,
                            flexBasis: 0,
                            flexShrink: 1,
                          }}
                          className="flex min-h-0 min-w-0 flex-col"
                        >
                          {pane === "live" ? (
                            <>
                              <PaneHeader
                                title={liveTitle}
                                active
                                {...dragProps("live")}
                              />
                              <div className="flex min-h-0 flex-1 flex-col">
                                {hasConversation ? (
                                  <>
                                    <Conversation
                                      messages={omp.messages}
                                      activity={omp.activity}
                                      turnActive={agentActive}
                                      onOpenFile={(file) =>
                                        void openWorkspaceFile(file)
                                      }
                                    />
                                    {composer}
                                  </>
                                ) : (
                                  <Welcome>{composer}</Welcome>
                                )}
                              </div>
                            </>
                          ) : (
                            <LivePane
                              omp={side}
                              availableModels={chatModels}
                              session={beside}
                              onActivate={() => {
                                const target = beside;
                                setBeside(null);
                                void openSession(target);
                              }}
                              onClose={() => setBeside(null)}
                              dragProps={dragProps("beside")}
                            />
                          )}
                        </div>
                        {index === 0 ? (
                          <Splitter
                            containerRef={panesRef}
                            onResize={setSplitRatio}
                            onReset={() => setSplitRatio(0.5)}
                          />
                        ) : null}
                      </Fragment>
                    ),
                  )}
                </motion.div>
              ) : !hasConversation ? (
                <motion.div
                  key="welcome"
                  variants={fadeUp}
                  initial="hidden"
                  animate="show"
                  exit="exit"
                  className="flex min-h-0 flex-1 flex-col"
                >
                  <Welcome>{composer}</Welcome>
                </motion.div>
              ) : (
                <motion.div
                  key="session"
                  variants={fadeIn}
                  initial="hidden"
                  animate="show"
                  exit="exit"
                  className="flex min-h-0 flex-1 flex-col"
                >
                  <Conversation
                    messages={omp.messages}
                    activity={omp.activity}
                    turnActive={agentActive}
                    onOpenFile={(file) => void openWorkspaceFile(file)}
                  />
                  {composer}
                </motion.div>
              )}
            </AnimatePresence>
          </main>

          <PreviewPanel
            preview={preview}
            open={previewOpen}
            width={previewWidth}
            onWidthChange={setPreviewWidth}
            onToggle={togglePreview}
          />
        </div>

        {/* Camada de configuração inicial: fica por cima de tudo e some quando
            a chave e o stack estiverem prontos. */}
        <Onboarding onboarding={onboarding} models={models} />
      </div>
    </MotionConfig>
  );
}

export default App;
