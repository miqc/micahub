import { motion } from "motion/react";
import type { ReactNode } from "react";
import { quick } from "../lib/motion";
import { Icon } from "./icons";
import type { RunStatus } from "../types";

function RailButton({
  label,
  active,
  disabled,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <motion.button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      whileHover={disabled ? undefined : { scale: 1.04 }}
      whileTap={disabled ? undefined : { scale: 0.95 }}
      transition={quick}
      className={`relative flex h-9 w-9 items-center justify-center rounded-[10px] transition-colors disabled:cursor-default disabled:opacity-30 ${
        active
          ? "bg-white/[0.07] text-mist-100"
          : "text-mist-400 hover:bg-white/[0.05] hover:text-mist-200"
      }`}
    >
      {active ? (
        <motion.span
          layoutId="rail-active"
          transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
          className="absolute -left-[9px] h-4 w-[2px] rounded-full bg-accent"
        />
      ) : null}
      {children}
    </motion.button>
  );
}

export function Rail({
  phase,
  connected,
  activityOpen,
  activityCount,
  onToggleActivity,
  onNewSession,
  onStart,
  usageOpen,
  onOpenUsage,
  settingsOpen,
  onOpenSettings,
  splitOpen,
  splitAvailable,
  onToggleSplit,
}: {
  phase: RunStatus;
  connected: boolean;
  activityOpen: boolean;
  activityCount: number;
  onToggleActivity: () => void;
  onNewSession: () => void;
  onStart: () => void;
  usageOpen: boolean;
  onOpenUsage: () => void;
  settingsOpen: boolean;
  onOpenSettings: () => void;
  /** Painel ao lado visível agora. */
  splitOpen: boolean;
  /** Existe uma segunda sessão viva para reabrir. */
  splitAvailable: boolean;
  onToggleSplit: () => void;
}) {
  return (
    <nav className="flex w-[52px] shrink-0 flex-col items-center gap-1 border-r border-white/[0.05] bg-ink-950 py-2.5">
      <span className="mb-2 flex h-9 w-9 items-center justify-center rounded-[10px] border border-white/[0.06] bg-ink-850">
        <span className="h-2.5 w-2.5 rotate-45 rounded-[2.5px] bg-accent" />
      </span>

      <RailButton
        label="Conversa"
        active={!usageOpen && !settingsOpen}
        onClick={usageOpen ? onOpenUsage : settingsOpen ? onOpenSettings : undefined}
      >
        <Icon name="chat" size={16} />
      </RailButton>

      <RailButton
        label={activityOpen ? "Ocultar atividade" : "Ver atividade do agente"}
        active={activityOpen}
        onClick={onToggleActivity}
      >
        <Icon name="activity" size={16} />
        {activityCount > 0 ? (
          <motion.span
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            transition={quick}
            className="absolute right-1.5 top-1.5 h-1 w-1 rounded-full bg-accent"
          />
        ) : null}
      </RailButton>

      <RailButton
        label="Uso por modelo"
        active={usageOpen}
        onClick={onOpenUsage}
      >
        <Icon name="usage" size={16} />
      </RailButton>

      <RailButton
        label={splitOpen ? "Fechar painel ao lado" : "Reabrir painel ao lado"}
        active={splitOpen}
        onClick={onToggleSplit}
        disabled={!splitAvailable && !splitOpen}
      >
        <Icon name="split" size={16} />
      </RailButton>

      <RailButton
        label="Nova sessão"
        onClick={onNewSession}
        disabled={!connected}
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
