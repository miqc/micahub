import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { useEffect, useState } from "react";
import { ActivityPanel } from "./components/ActivityPanel";
import { Composer } from "./components/Composer";
import { Conversation } from "./components/Conversation";
import { Rail } from "./components/Rail";
import { Sidebar } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import { Welcome } from "./components/Welcome";
import { Icon } from "./components/icons";
import { ProjectSwitcher } from "./components/ProjectSwitcher";
import { basename, samePath } from "./lib/paths";
import { fadeIn, fadeUp } from "./lib/motion";
import { useProjects } from "./hooks/useProjects";
import { inTauri, useOmpSession } from "./hooks/useOmpSession";

function App() {
  const omp = useOmpSession();
  const projects = useProjects();
  const [activityOpen, setActivityOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // Papel escolhido no composer. O OMP não informa o papel ativo em
  // `get_state`, então guardamos a escolha; trocar de modelo a descarta.
  const [activeRole, setActiveRole] = useState<string | null>(null);
  const streaming = omp.phase === "streaming";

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

  const hasConversation = omp.messages.length > 0;

  const composer = (
    <Composer
      disabled={!inTauri}
      streaming={streaming}
      models={omp.models}
      catalog={omp.catalog}
      roles={omp.roles}
      selectedModel={selectedModel}
      thinkingLevel={omp.session?.thinkingLevel ?? null}
      thinkingLevels={omp.session?.thinkingLevels ?? []}
      directory={actualCwd ?? effectiveCwd}
      autoApprove={omp.autoApprove}
      contextUsed={contextUsed}
      onSend={(text) => void omp.send(text)}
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
      onToggleAutoApprove={() => omp.setAutoApprove((value) => !value)}
    />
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
              {!hasConversation ? (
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
            onToggle={() => setActivityOpen((value) => !value)}
          />
        </div>
      </div>
    </MotionConfig>
  );
}

export default App;
