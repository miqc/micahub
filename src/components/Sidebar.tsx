import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useMemo, useState, type ReactNode } from "react";
import { basename } from "../lib/paths";
import { relativeTime } from "../lib/time";
import { DURATION, EASE, quick, staggerItem } from "../lib/motion";
import type { SessionSummary } from "../types";
import { Icon } from "./icons";
import { EmptyHistoryArt } from "./illustrations";

const EXPANDED_WIDTH = 272;
const COLLAPSED_WIDTH = 60;

function samePath(a: string | null, b: string | null) {
  if (!a || !b) return false;
  const normalize = (value: string) =>
    value.replace(/^\\\\\?\\/, "").replace(/\\/g, "/").toLowerCase();
  return normalize(a) === normalize(b);
}

const DAY = 86_400_000;

function groupSessions(sessions: SessionSummary[]) {
  const now = Date.now();
  const groups: { label: string; items: SessionSummary[] }[] = [
    { label: "Hoje", items: [] },
    { label: "Ontem", items: [] },
    { label: "Últimos 7 dias", items: [] },
    { label: "Mais antigas", items: [] },
  ];

  for (const item of sessions) {
    const age = now - (item.updatedAt || 0);
    if (age < DAY) groups[0].items.push(item);
    else if (age < 2 * DAY) groups[1].items.push(item);
    else if (age < 7 * DAY) groups[2].items.push(item);
    else groups[3].items.push(item);
  }

  return groups.filter((group) => group.items.length > 0);
}

function HistoryRow({
  item,
  active,
  busy,
  background,
  backgroundBusy,
  disabled,
  index,
  onClick,
  onOpenBeside,
}: {
  item: SessionSummary;
  active: boolean;
  busy: boolean;
  /** Rodando no painel ao lado, fora da vista. */
  background: boolean;
  /** A sessão ao lado está executando agora (não só aberta). */
  backgroundBusy: boolean;
  disabled: boolean;
  index: number;
  onClick: () => void;
  onOpenBeside: () => void;
}) {
  const cwd = item.cwd ? basename(item.cwd) : null;

  return (
    <motion.div
      title={`${item.title}${item.cwd ? `\n${item.cwd}` : ""}`}
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={staggerItem(index)}
      whileHover={disabled ? undefined : { x: 1 }}
      className={`group relative rounded-[10px] transition-colors ${
        active ? "bg-white/[0.055]" : "hover:bg-white/[0.035]"
      } ${disabled ? "opacity-50" : ""}`}
    >
      {/* Indicador único: ao trocar de conversa ele desliza, em vez de piscar. */}
      {active ? (
        <motion.span
          layoutId="session-active-bar"
          transition={{ duration: DURATION.base, ease: EASE }}
          className="absolute bottom-2 left-0 top-2 w-[2px] rounded-full bg-accent"
        />
      ) : null}

      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        className="flex w-full flex-col gap-1 py-2 pl-3 pr-2.5 text-left disabled:cursor-default"
      >
      <span className="flex items-baseline gap-2">
        <span
          className={`min-w-0 flex-1 truncate text-[12.5px] leading-4 ${
            active
              ? "font-medium text-mist-100"
              : "text-mist-200 group-hover:text-mist-100"
          }`}
        >
          {item.title}
        </span>
        {busy || background ? (
          <span
            className="flex shrink-0 items-center gap-1"
            title={
              busy || backgroundBusy
                ? "Executando"
                : "Aberta no painel ao lado"
            }
          >
            <Icon
              name="spinner"
              size={11}
              className={`shrink-0 ${
                busy || backgroundBusy
                  ? "animate-spin-slow text-accent"
                  : "text-accent/40"
              }`}
            />
            {background ? (
              <span className="text-[9px] uppercase tracking-wide text-accent/60">
                lado
              </span>
            ) : null}
          </span>
        ) : (
          <span
            className={`shrink-0 text-[10px] tabular-nums ${
              active ? "text-accent/70" : "text-mist-500"
            }`}
          >
            {relativeTime(item.updatedAt)}
          </span>
        )}
      </span>

      {cwd ? (
        <span className="flex min-w-0 items-center gap-1 text-[10.5px] leading-4 text-mist-500">
          <Icon name="folder" size={10} className="shrink-0 opacity-70" />
          <span className="truncate">{cwd}</span>
        </span>
      ) : null}
      </button>

      {/* Abrir ao lado: mesma conversa em painel próprio, sem trocar a ativa. */}
      <button
        type="button"
        onClick={onOpenBeside}
        disabled={disabled}
        aria-label={`Abrir "${item.title}" ao lado`}
        title="Abrir ao lado"
        className="absolute right-1 top-1.5 flex h-5 w-5 items-center justify-center rounded text-mist-500 opacity-0 transition-all hover:bg-white/[0.08] hover:text-mist-100 focus-visible:opacity-100 group-hover:opacity-100 disabled:hidden"
      >
        <Icon name="split" size={11} />
      </button>
    </motion.div>
  );
}

export function Sidebar({
  connected,
  open,
  onToggleOpen,
  activePath,
  directory,
  projectSwitcher,
  sessions,
  resuming,
  onNewSession,
  onOpenSession,
  onOpenBeside,
  backgroundPath,
  backgroundBusy,
}: {
  connected: boolean;
  open: boolean;
  onToggleOpen: () => void;
  activePath: string | null;
  directory: string | null;
  /** Seletor de projetos montado pela tela (o Sidebar não conhece o cadastro). */
  projectSwitcher: ReactNode;
  sessions: SessionSummary[];
  resuming: string | null;
  onNewSession: () => void;
  onOpenSession: (summary: SessionSummary) => void;
  /** Abre a conversa em painel ao lado, sem torná-la a sessão ativa. */
  onOpenBeside: (summary: SessionSummary) => void;
  /** Conversa rodando na sessão secundária (painel ao lado, mesmo fechado). */
  backgroundPath: string | null;
  backgroundBusy: boolean;
}) {
  const [query, setQuery] = useState("");
  const reduce = useReducedMotion();

  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = needle
      ? sessions.filter((item) =>
          `${item.title} ${item.cwd ?? ""}`.toLowerCase().includes(needle),
        )
      : sessions;
    return groupSessions(filtered);
  }, [query, sessions]);

  const project = directory ? basename(directory) : "Sem projeto";
  let rowIndex = 0;

  return (
    <motion.aside
      initial={false}
      animate={{ width: open ? EXPANDED_WIDTH : COLLAPSED_WIDTH }}
      transition={{ duration: reduce ? 0 : DURATION.slow, ease: EASE }}
      className="flex shrink-0 flex-col overflow-hidden border-r border-white/[0.05] bg-ink-900"
    >
      <AnimatePresence initial={false} mode="wait">
        {open ? (
          <motion.div
            key="expanded"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { ...quick, delay: 0.06 } }}
            exit={{ opacity: 0, transition: quick }}
            className="flex min-h-0 flex-1 flex-col"
          >
            <div className="flex flex-col gap-2 border-b border-white/[0.04] px-3 pb-3 pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-mist-500">
                  Projeto
                </span>
                <button
                  type="button"
                  onClick={onToggleOpen}
                  aria-label="Recolher barra lateral"
                  aria-expanded
                  title="Recolher barra lateral"
                  className="flex h-6 w-6 items-center justify-center rounded-md text-mist-500 transition-colors hover:bg-white/[0.06] hover:text-mist-200"
                >
                  <Icon name="panel-close" size={13} />
                </button>
              </div>

              {projectSwitcher}

              <motion.button
                type="button"
                onClick={onNewSession}
                disabled={!connected}
                whileHover={connected ? { y: -1 } : undefined}
                whileTap={connected ? { scale: 0.985 } : undefined}
                transition={quick}
                className="flex h-9 w-full items-center justify-center gap-1.5 rounded-[10px] bg-accent text-xs font-semibold text-[#08130C] transition-colors hover:bg-accent-strong disabled:cursor-default disabled:bg-ink-750 disabled:text-mist-500"
              >
                <Icon name="plus" size={14} strokeWidth={1.9} />
                Nova sessão
              </motion.button>

              <label className="flex h-8 items-center gap-2 rounded-[10px] border border-white/[0.06] bg-ink-850/70 px-2.5 transition-colors focus-within:border-white/[0.14] focus-within:bg-ink-850">
                <Icon name="search" size={12} className="shrink-0 text-mist-500" />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Buscar conversas"
                  aria-label="Buscar conversas"
                  spellCheck={false}
                  className="w-full bg-transparent text-xs text-mist-100 outline-none placeholder:text-mist-500"
                />
                <AnimatePresence initial={false}>
                  {query ? (
                    <motion.button
                      type="button"
                      aria-label="Limpar busca"
                      onClick={() => setQuery("")}
                      initial={{ opacity: 0, scale: 0.8 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.8 }}
                      transition={quick}
                      className="shrink-0 text-mist-500 transition-colors hover:text-mist-200"
                    >
                      <Icon name="close" size={11} />
                    </motion.button>
                  ) : null}
                </AnimatePresence>
              </label>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
              {groups.length === 0 ? (
                <motion.div
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ ...quick, delay: 0.04 }}
                  className="flex flex-col items-center px-4 py-8 text-center"
                >
                  {sessions.length === 0 ? (
                    <>
                      <EmptyHistoryArt className="mb-3 h-[68px] w-[98px] text-mist-500" />
                      <p className="text-[11.5px] leading-5 text-mist-400">
                        Nenhuma conversa neste diretório.
                      </p>
                      <p className="mt-0.5 text-[10.5px] leading-4 text-mist-500">
                        Cada pasta tem o seu próprio histórico.
                      </p>
                    </>
                  ) : (
                    <>
                      <Icon name="search" size={16} className="mb-2 text-ink-400" />
                      <p className="text-[11.5px] leading-5 text-mist-500">
                        Nenhuma conversa encontrada para essa busca.
                      </p>
                    </>
                  )}
                </motion.div>
              ) : (
                <div className="flex flex-col">
                  {groups.map((group) => (
                    <div key={group.label} className="flex flex-col gap-px">
                      <p className="sticky top-0 z-10 -mx-2 mb-1 mt-3 bg-ink-900/95 px-4 py-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-mist-500 backdrop-blur-sm">
                        {group.label}
                      </p>
                      {group.items.map((item) => (
                        <HistoryRow
                          key={item.path}
                          item={item}
                          index={rowIndex++}
                          active={samePath(activePath, item.path)}
                          busy={resuming === item.path}
                background={
                  !samePath(item.path, activePath) &&
                  samePath(item.path, backgroundPath)
                }
                backgroundBusy={backgroundBusy}
                          disabled={Boolean(resuming)}
                          onClick={() => onOpenSession(item)}
                onOpenBeside={() => onOpenBeside(item)}
                        />
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex shrink-0 items-center border-t border-white/[0.04] px-3 py-2 text-[10.5px] text-mist-500">
              <span className="tabular-nums">
                {sessions.length}{" "}
                {sessions.length === 1 ? "conversa" : "conversas"}
              </span>
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="collapsed"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { ...quick, delay: 0.08 } }}
            exit={{ opacity: 0, transition: quick }}
            className="flex min-h-0 flex-1 flex-col items-center gap-2 px-2 py-3"
          >
            <button
              type="button"
              onClick={onToggleOpen}
              aria-label="Expandir barra lateral"
              aria-expanded={false}
              title="Expandir barra lateral"
              className="flex h-8 w-8 items-center justify-center rounded-[10px] text-mist-400 transition-colors hover:bg-white/[0.06] hover:text-mist-100"
            >
              <Icon name="panel-open" size={14} />
            </button>

            <span
              title={project}
              className="flex h-8 w-8 items-center justify-center rounded-[9px] bg-accent/10 text-accent"
            >
              <Icon name="folder" size={14} />
            </span>

            <button
              type="button"
              onClick={onNewSession}
              disabled={!connected}
              aria-label="Nova sessão"
              title="Nova sessão"
              className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-accent text-[#08130C] transition-colors hover:bg-accent-strong disabled:cursor-default disabled:bg-ink-750 disabled:text-mist-500"
            >
              <Icon name="plus" size={14} strokeWidth={1.9} />
            </button>

          </motion.div>
        )}
      </AnimatePresence>
    </motion.aside>
  );
}
