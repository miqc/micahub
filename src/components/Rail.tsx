import { motion } from "motion/react";
import type { ReactNode } from "react";
import { quick } from "../lib/motion";
import { Icon } from "./icons";
import type { RunStatus } from "../types";

function RailButton({
  label,
  active,
  accent,
  expanded,
  disabled,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  /** Ação primária: usa o verde da marca em vez do cinza da navegação. */
  accent?: boolean;
  /** Botão que controla um painel: expõe o estado para leitores de tela. */
  expanded?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <motion.button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={expanded === undefined ? active : undefined}
      aria-expanded={expanded}
      disabled={disabled}
      onClick={onClick}
      whileHover={disabled ? undefined : { scale: 1.04 }}
      whileTap={disabled ? undefined : { scale: 0.95 }}
      transition={quick}
      className={`relative flex h-9 w-9 items-center justify-center rounded-[10px] transition-colors disabled:cursor-default disabled:opacity-30 ${
        active
          ? "bg-white/[0.07] text-mist-100"
          : accent
            ? "text-accent/90 hover:bg-accent/[0.1] hover:text-accent"
            : "text-mist-400 hover:bg-white/[0.05] hover:text-mist-200"
      }`}
    >
      {active ? (
        <motion.span
          layoutId="rail-active"
          transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
          /* Na borda esquerda do rail, inteiro: `-left-2` alinha em x=0;
             mais para fora o traço seria cortado pela janela. */
          className="absolute -left-2 h-4 w-[2px] rounded-full bg-accent"
        />
      ) : null}
      {children}
    </motion.button>
  );
}

export function Rail({
  phase,
  connected,
  previewOpen,
  previewAvailable,
  onTogglePreview,
  onNewSession,
  onOpenChat,
  onStart,
  usageOpen,
  onOpenUsage,
  modelsOpen,
  onOpenModels,
  settingsOpen,
  onOpenSettings,
  splitOpen,
  splitAvailable,
  onToggleSplit,
  sidebarOpen,
  onToggleSidebar,
}: {
  phase: RunStatus;
  connected: boolean;
  /** Painel de preview visível agora. */
  previewOpen: boolean;
  /** O projeto tem um servidor de desenvolvimento reconhecido. */
  /** A conversa atual tem preview (o botão aparece; o ponto indica fechado). */
  previewAvailable: boolean;
  onTogglePreview: () => void;
  onNewSession: () => void;
  /** Volta à conversa (sai de uso/modelos/configurações). */
  onOpenChat: () => void;
  onStart: () => void;
  usageOpen: boolean;
  onOpenUsage: () => void;
  modelsOpen: boolean;
  onOpenModels: () => void;
  settingsOpen: boolean;
  onOpenSettings: () => void;
  /** Painel ao lado visível agora. */
  splitOpen: boolean;
  /** Existe uma segunda sessão viva para reabrir. */
  splitAvailable: boolean;
  onToggleSplit: () => void;
  /** Histórico lateral visível. */
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
}) {
  return (
    // O rail começa direto na navegação: a marca já aparece na barra de
    // título e no avatar das respostas, e o quadrado da logo só ocupava a
    // altura útil do topo.
    <nav className="flex w-[52px] shrink-0 flex-col items-center gap-1 border-r border-white/[0.05] bg-ink-950 py-2.5">
      {/* Com a lateral aberta, recolher é ação do cabeçalho dela. Aqui o
          botão só existe quando a coluna saiu do layout — é o único caminho
          de volta, e o rail fica sem um controle que já está à vista. */}
      {sidebarOpen ? null : (
        <>
          <RailButton
            label="Expandir barra lateral"
            expanded={false}
            onClick={onToggleSidebar}
          >
            <Icon name="panel-open" size={16} />
          </RailButton>
          <span className="my-1 h-px w-5 bg-white/[0.07]" aria-hidden />
        </>
      )}

      <RailButton
        label="Conversa"
        active={!usageOpen && !settingsOpen && !modelsOpen}
        onClick={onOpenChat}
      >
        <Icon name="chat" size={16} />
      </RailButton>

      {/* Preview e atividade ocupam o mesmo painel direito: o botão escolhe
          qual dos dois está à vista. O preview pertence à conversa que o
          criou — nas outras o botão sai de cena com o painel. */}
      {previewAvailable || previewOpen ? (
        <RailButton
          label={previewOpen ? "Ocultar preview" : "Ver preview da aplicação"}
          active={previewOpen}
          onClick={onTogglePreview}
        >
          <Icon name="preview" size={16} />
          {previewAvailable && !previewOpen ? (
            <motion.span
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              transition={quick}
              className="absolute right-1.5 top-1.5 h-1 w-1 rounded-full bg-accent"
            />
          ) : null}
        </RailButton>
      ) : null}

      <RailButton
        label="Uso por modelo"
        active={usageOpen}
        onClick={onOpenUsage}
      >
        <Icon name="usage" size={16} />
      </RailButton>

      <RailButton
        label="Modelos"
        active={modelsOpen}
        onClick={onOpenModels}
      >
        <Icon name="layers" size={16} />
      </RailButton>

      <RailButton
        label={splitOpen ? "Fechar painel ao lado" : "Reabrir painel ao lado"}
        active={splitOpen}
        onClick={onToggleSplit}
        disabled={!splitAvailable && !splitOpen}
      >
        <Icon name="split" size={16} />
      </RailButton>

      {/* Ação primária do produto: o único botão do rail com o verde da
          marca. Clicar volta à conversa antes de criar, para o resultado
          aparecer onde o usuário está olhando. */}
      <RailButton
        label="Nova sessão"
        accent
        onClick={() => {
          onOpenChat();
          onNewSession();
        }}
      >
        <Icon name="plus" size={16} />
      </RailButton>

      <div className="mt-auto flex flex-col items-center gap-1">
        <RailButton
          label="Configurações"
          active={settingsOpen}
          onClick={onOpenSettings}
        >
          <Icon name="settings" size={16} />
        </RailButton>

        {connected ? null : (
          <RailButton
            label="Iniciar o OMP"
            onClick={onStart}
            disabled={phase === "starting"}
          >
            <Icon name="refresh" size={15} />
          </RailButton>
        )}
      </div>
    </nav>
  );
}
