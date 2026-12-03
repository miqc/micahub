import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { Fragment, useEffect, useRef, useState } from "react";
import { ActivityPanel } from "./components/ActivityPanel";
import { Composer } from "./components/Composer";
import { Conversation } from "./components/Conversation";
import { Rail } from "./components/Rail";
import { Sidebar } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import { TodoBar } from "./components/TodoBar";
import { UsagePanel } from "./components/UsagePanel";
import { SettingsPanel } from "./components/SettingsPanel";
import { LivePane } from "./components/LivePane";
import { PaneHeader, Splitter } from "./components/SplitView";
import { Welcome } from "./components/Welcome";
import { Icon } from "./components/icons";
import { ProjectSwitcher } from "./components/ProjectSwitcher";
import { basename, samePath } from "./lib/paths";
import { fadeIn, fadeUp } from "./lib/motion";
import { useProjects } from "./hooks/useProjects";
import { useModelCost } from "./hooks/useModelCost";
import { inTauri, useOmpSession } from "./hooks/useOmpSession";
import type { SessionSummary } from "./types";

function App() {
  const omp = useOmpSession();
  /**
   * Segunda sessão viva.
   *
   * O hook fica aqui, não dentro do painel: assim o processo do OMP continua
   * rodando mesmo quando o painel sai da tela (outra aba, modo foco, split
   * fechado). Desmontar o painel não pode interromper o agente.
   */
  const side = useOmpSession(1);
  const projects = useProjects();
  const [activityOpen, setActivityOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // Área principal: conversa, uso ou configurações. A lateral segue acessível.
  const [view, setView] = useState<"chat" | "usage" | "settings">("chat");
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
  const settingsOpen = view === "settings";
  // Papel escolhido no composer. O OMP não informa o papel ativo em
  // `get_state`, então guardamos a escolha; trocar de modelo a descarta.
  const [activeRole, setActiveRole] = useState<string | null>(null);
  const streaming = omp.phase === "streaming";
  // Plano que sobrou de um turno interrompido não conta como execução.
  const planLive = streaming && !omp.planStale;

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
  // Diretório que o processo do OMP está usando de fato. A interface não
  // assume que ele é o projeto selecionado: quando divergem, isso é mostrado.
  const actualCwd = omp.launch?.workingDirectory ?? null;
  // Diretório efetivo: o projeto escolhido ou, sem projeto, o padrão do OMP —
  // mesma lógica do próprio OMP, que roda numa pasta padrão até você escolher.
  const fallbackCwd = omp.environment?.workingDirectory ?? null;
  const effectiveCwd = projects.active?.path ?? fallbackCwd;
  const directory = effectiveCwd ?? actualCwd;

  // Cada diretório tem seu histórico: o backend lista só as conversas do cwd
  // em foco, como o `/resume` do OMP.
  useEffect(() => {
    omp.setSessionsScope(effectiveCwd);
  }, [effectiveCwd, omp.setSessionsScope]);

  const visibleSessions = omp.sessions;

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
    await omp.reconnect();
  };

  const pickProject = async () => {
    if (streaming) return;
    const next = await projects.pickAndAdd();
    if (!next) return;
    await omp.reconnect();
  };

  /** Volta ao diretório padrão do OMP (sem projeto ativo). */
  const useDefaultProject = async () => {
    if (streaming || projects.busy || !projects.active) return;
    const next = await projects.deactivate();
    if (!next) return;
    await omp.reconnect();
  };

  const removeProject = async (id: string) => {
    const wasActive = projects.active?.id === id;
    const next = await projects.remove(id);
    if (!next || !wasActive) return;
    // Sem projeto ativo o agente volta ao diretório padrão do ambiente.
    await omp.reconnect();
  };

  const openSession = async (summary: Parameters<typeof omp.openSession>[0]) => {
    // A mesma conversa não pode ficar dos dois lados: o painel ao lado fecha.
    if (beside && samePath(beside.path, summary.path)) setBeside(null);
    await omp.openSession(summary);
    // Abrir uma conversa de outro workspace deixa o projeto coerente com ela.
    const owner = projects.items.find((item) => samePath(item.path, summary.cwd));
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

  const composer = (
    <>
      {/* Plano fixado acima do campo, como no OMP: acompanhamento imediato. */}
      <TodoBar phases={omp.session?.todos ?? []} running={planLive} />
      <Composer
        disabled={!inTauri}
        streaming={streaming}
        models={omp.models}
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
          context={actualCwd ? basename(actualCwd) : null}
        />

        <div className="flex min-h-0 flex-1">
          <Rail
            phase={omp.phase}
            connected={omp.connected}
            activityOpen={activityOpen}
            activityCount={omp.activity.length}
            onToggleActivity={() => setActivityOpen((value) => !value)}
            onNewSession={() => void omp.newSession()}
            onStart={() => void omp.start()}
            usageOpen={usageOpen}
            onOpenUsage={() =>
              setView((current) => (current === "usage" ? "chat" : "usage"))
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
          />

          <Sidebar
            connected={omp.connected}
            open={sidebarOpen}
            onToggleOpen={() => setSidebarOpen((value) => !value)}
            activePath={omp.session?.sessionFile ?? null}
            directory={directory}
            projectSwitcher={
              <ProjectSwitcher
                items={projects.items}
                active={projects.active}
                fallbackCwd={fallbackCwd}
                actualCwd={actualCwd}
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
            resuming={omp.resuming}
            onNewSession={() => void omp.newSession()}
            onOpenSession={(summary) => void openSession(summary)}
            backgroundPath={side.session?.sessionFile ?? null}
            backgroundBusy={side.phase === "streaming"}
            onOpenBeside={(summary) => {
              // Mesma conversa do painel ativo não vira cópia de si mesma.
              if (samePath(summary.path, omp.session?.sessionFile ?? null)) return;
              setBeside(summary);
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
                  <Conversation messages={omp.messages} activity={omp.activity} />
                  {composer}
                </motion.div>
              )}
            </AnimatePresence>
          </main>

          <ActivityPanel
            open={activityOpen}
            activity={omp.activity}
            todos={omp.session?.todos ?? []}
            streaming={planLive}
            onToggle={() => setActivityOpen((value) => !value)}
          />
        </div>
      </div>
    </MotionConfig>
  );
}

export default App;
