import { motion } from "motion/react";
import { Conversation } from "./Conversation";
import { Composer } from "./Composer";
import { PaneAction, PaneHeader } from "./SplitView";
import { Welcome } from "./Welcome";
import { Icon } from "./icons";
import { useModelCost } from "../hooks/useModelCost";
import type { useOmpSession } from "../hooks/useOmpSession";
import type { ModelInfo, SessionSummary } from "../types";

/**
 * Segunda conversa viva, em painel próprio.
 *
 * Usa o slot 1 do backend: processo `omp.exe` independente, canal de eventos
 * próprio. As duas conversas rodam e aceitam digitação ao mesmo tempo — igual
 * a dois editores lado a lado.
 */
export function LivePane({
  omp,
  availableModels,
  session,
  onClose,
  onActivate,
  dragProps,
}: {
  /** Sessão viva do slot 1 — criada na tela, não aqui, para sobreviver ao desmonte. */
  omp: ReturnType<typeof useOmpSession>;
  /** Interseção do catálogo do OMP com o stack do MicaHub. */
  availableModels: ModelInfo[];
  session: SessionSummary;
  onClose: () => void;
  /** Traz esta conversa para o painel principal (o painel ao lado fecha). */
  onActivate: () => void;
  dragProps: {
    onDragStart: () => void;
    onDrop: () => void;
    onDragEnd: () => void;
  };
}) {
  const currentModel =
    omp.models.find(
      (model) =>
        model.id === omp.session?.model &&
        model.provider === omp.session?.provider,
    ) ?? omp.models.find((model) => model.id === omp.session?.model);

  const selectedModel = currentModel
    ? `${currentModel.provider}::${currentModel.id}`
    : "";
  const streaming = omp.phase === "streaming";
  const contextUsed =
    omp.session?.contextWindow && omp.session.contextTokens != null
      ? (omp.session.contextTokens / omp.session.contextWindow) * 100
      : (omp.session?.contextPercent ?? null);
  const cost = useModelCost(omp.session?.model ?? null, omp.turnCount);
  const hasConversation = omp.messages.length > 0;

  const composer = (
    <Composer
      disabled={!omp.connected}
      streaming={streaming}
      models={availableModels}
      catalog={omp.catalog}
      roles={omp.roles}
      selectedModel={selectedModel}
      thinkingLevel={omp.session?.thinkingLevel ?? null}
      thinkingLevels={omp.session?.thinkingLevels ?? []}
      contextUsed={contextUsed}
      dailyCost={cost.cost}
      onSend={(text, images) => void omp.send(text, images)}
      onAbort={() => void omp.abort()}
      onSelectModel={(provider, modelId) => void omp.selectModel(provider, modelId)}
      onSelectThinking={(level) =>
        void omp.setThinkingLevel(
          level,
          currentModel?.provider ?? null,
          currentModel?.id ?? null,
        )
      }
      onSelectRole={(role) => void omp.selectRole(role)}
      activeRole={null}
      onAssignRole={(role, model) => void omp.setModelRole(role, model)}
    />
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-ink-950">
      <PaneHeader
        title={session.title}
        subtitle={session.projectName ?? session.cwd}
        {...dragProps}
        actions={
          <>
            <PaneAction
              label="Trazer para o painel principal"
              icon="chat"
              onClick={onActivate}
            />
            <PaneAction label="Fechar painel" icon="close" onClick={onClose} danger />
          </>
        }
      />

      {omp.error ? (
        <div className="mx-3 mt-2 flex items-start gap-2 rounded-card border border-amber-400/20 bg-amber-400/[0.06] px-2.5 py-2">
          <Icon name="warning" size={11} className="mt-0.5 shrink-0 text-amber-300/90" />
          <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[11px] leading-4 text-amber-200/90">
            {omp.error}
          </p>
          <button
            type="button"
            onClick={omp.dismissError}
            aria-label="Fechar aviso"
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-mist-400 hover:bg-white/[0.06] hover:text-mist-100"
          >
            <Icon name="close" size={10} />
          </button>
        </div>
      ) : null}

      {omp.resuming && !hasConversation ? (
        <p className="m-4 flex items-center gap-2 text-[11.5px] text-mist-500">
          <Icon name="spinner" size={12} className="animate-spin-slow" />
          Abrindo a conversa…
        </p>
      ) : null}

      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        className="flex min-h-0 flex-1 flex-col"
      >
        {hasConversation ? (
          <>
            <Conversation
              messages={omp.messages}
              activity={omp.activity}
              turnActive={omp.phase === "streaming" || omp.sending}
            />
            {composer}
          </>
        ) : (
          <Welcome>{composer}</Welcome>
        )}
      </motion.div>
    </div>
  );
}
