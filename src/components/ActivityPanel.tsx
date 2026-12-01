import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useRef } from "react";
import { categoryLabel, countStatus } from "../lib/activity";
import { DURATION, EASE, fadeIn, quick } from "../lib/motion";
import type { ActivityEntry } from "../types";
import { Icon } from "./icons";
import { EmptyActivityArt } from "./illustrations";

const OPEN_WIDTH = 304;
const DOCK_WIDTH = 40;

/** Cor do estado; a troca é animada na linha, sem classe que pisque. */
const STATUS_COLOR: Record<ActivityEntry["status"], string> = {
  running: "rgb(110, 231, 160)",
  done: "rgba(110, 231, 160, 0.6)",
  error: "rgb(248, 113, 113)",
  warning: "rgb(251, 191, 36)",
  info: "rgb(92, 92, 86)",
};

function elapsed(entry: ActivityEntry) {
  const end = entry.endedAt ?? Date.now();
  const ms = Math.max(0, end - entry.startedAt);
  if (ms < 1000) return `${ms}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${Math.round(seconds % 60)}s`;
}

function ActivityRow({ entry }: { entry: ActivityEntry }) {
  const isTool = entry.kind === "tool";

  return (
    <motion.li
      layout="position"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={quick}
      className="flex flex-col gap-1 rounded-[10px] border border-white/[0.05] bg-ink-850 px-2.5 py-2"
    >
      <div className="flex items-center gap-2">
        <motion.span
          animate={{
            backgroundColor: STATUS_COLOR[entry.status],
            scale: entry.status === "running" ? [1, 1.3, 1] : 1,
          }}
          transition={
            entry.status === "running"
              ? { duration: 1.4, repeat: Infinity, ease: "easeInOut" }
              : quick
          }
          className="h-1.5 w-1.5 shrink-0 rounded-full"
        />
        <span className="shrink-0 text-mist-500">
          <Icon name={isTool ? "tools" : "dot"} size={11} />
        </span>
        <span className="min-w-0 flex-1 truncate text-[11.5px] text-mist-200">
          {entry.label ?? entry.name}
        </span>
        {entry.kind === "tool" ? (
          <span className="shrink-0 text-[9.5px] uppercase tracking-[0.08em] text-mist-500">
            {categoryLabel(entry.category)}
          </span>
        ) : null}
        <span className="shrink-0 text-[10px] tabular-nums text-mist-500">
          {elapsed(entry)}
        </span>
      </div>

      {entry.detail ? (
        <p
          title={entry.detail}
          className="line-clamp-2 break-words pl-[26px] font-mono text-[10.5px] leading-4 text-mist-500"
        >
          {entry.detail}
        </p>
      ) : null}

      {entry.preview ? (
        <pre
          title={entry.preview}
          className="max-h-24 overflow-hidden whitespace-pre-wrap break-words rounded-md bg-ink-950/70 px-2 py-1.5 font-mono text-[10px] leading-4 text-mist-400"
        >
          {entry.preview}
        </pre>
      ) : null}
    </motion.li>
  );
}

function Dock({
  running,
  count,
  onToggle,
}: {
  running: number;
  count: number;
  onToggle: () => void;
}) {
  return (
    <motion.div
      key="dock"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition: quick }}
      exit={{ opacity: 0, transition: { ...quick, duration: 0.08 } }}
      className="flex h-full w-10 flex-col items-center py-3"
    >
      <button
        type="button"
        onClick={onToggle}
        title="Abrir atividade do agente"
        aria-label="Abrir atividade do agente"
        aria-expanded={false}
        className="group relative flex h-9 w-9 items-center justify-center rounded-[10px] text-mist-400 transition-colors hover:bg-white/[0.05] hover:text-mist-100"
      >
        <Icon name="panel-open" size={15} />
        {running > 0 ? (
          <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 animate-pulse-soft rounded-full bg-accent ring-2 ring-ink-900" />
        ) : count > 0 ? (
          <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-accent/70 ring-2 ring-ink-900" />
        ) : null}
      </button>

      <button
        type="button"
        onClick={onToggle}
        tabIndex={-1}
        aria-hidden="true"
        className="mt-2 select-none text-[10px] font-medium uppercase tracking-[0.16em] text-mist-500 transition-colors [writing-mode:vertical-rl] hover:text-mist-300"
      >
        Atividade
      </button>

      {count > 0 ? (
        <motion.span
          key={count}
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={quick}
          className="mt-auto rounded-md bg-white/[0.04] px-1.5 py-0.5 text-[10px] tabular-nums text-mist-500"
        >
          {count}
        </motion.span>
      ) : null}
    </motion.div>
  );
}

export function ActivityPanel({
  open,
  activity,
  onToggle,
}: {
  open: boolean;
  activity: ActivityEntry[];
  onToggle: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const last = activity[activity.length - 1];
  const reduce = useReducedMotion();

  useEffect(() => {
    if (!open) return;
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [open, activity.length, last?.preview]);

  const running = countStatus(activity, "running");
  const errors = countStatus(activity, "error");
  const width = open ? OPEN_WIDTH : activity.length > 0 ? DOCK_WIDTH : 0;

  return (
    <motion.div
      initial={false}
      animate={{ width }}
      transition={{ duration: reduce ? 0 : DURATION.slow, ease: EASE }}
      className="shrink-0 overflow-hidden border-l border-white/[0.05] bg-ink-900"
    >
      <AnimatePresence initial={false} mode="wait">
        {open ? (
          <motion.aside
            key="panel"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { ...quick, delay: 0.04 } }}
            exit={{ opacity: 0, transition: quick }}
            className="flex h-full w-[304px] flex-col"
          >
            <div className="flex h-11 shrink-0 items-center gap-2 border-b border-white/[0.04] px-3">
              <span className="text-mist-400">
                <Icon name="activity" size={14} />
              </span>
              <span className="text-xs font-semibold text-mist-100">
                Atividade
              </span>
              <AnimatePresence initial={false}>
                {running > 0 ? (
                  <motion.span
                    key="running"
                    variants={fadeIn}
                    initial="hidden"
                    animate="show"
                    exit="exit"
                    className="flex items-center gap-1 rounded-full bg-accent/10 px-1.5 py-0.5 text-[10px] text-accent/90"
                  >
                    <Icon name="spinner" size={9} className="animate-spin-slow" />
                    {running} em execução
                  </motion.span>
                ) : null}
              </AnimatePresence>
              <button
                type="button"
                onClick={onToggle}
                aria-label="Recolher atividade"
                aria-expanded
                title="Recolher painel"
                className="ml-auto flex h-6 w-6 items-center justify-center rounded-md text-mist-500 transition-colors hover:bg-white/[0.06] hover:text-mist-200"
              >
                <Icon name="panel-close" size={13} />
              </button>
            </div>

            <AnimatePresence initial={false}>
              {errors > 0 ? (
                <motion.p
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  className="mx-3 mt-2 flex items-start gap-1.5 overflow-hidden rounded-[10px] border border-red-400/20 bg-red-400/[0.06] px-2 py-1.5 text-[10.5px] leading-4 text-red-200/90"
                >
                  <Icon name="warning" size={11} className="mt-px shrink-0" />
                  {errors} {errors === 1 ? "etapa falhou" : "etapas falharam"}{" "}
                  neste turno.
                </motion.p>
              ) : null}
            </AnimatePresence>

            <div
              ref={scrollRef}
              className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5"
            >
              {activity.length === 0 ? (
                <motion.div
                  variants={fadeIn}
                  initial="hidden"
                  animate="show"
                  className="flex h-full flex-col items-center justify-center gap-1 px-5 text-center"
                >
                  <EmptyActivityArt className="mb-2 h-[74px] w-[106px] text-mist-500" />
                  <p className="text-[11.5px] leading-5 text-mist-400">
                    Nada por aqui ainda.
                  </p>
                  <p className="text-[10.5px] leading-4 text-mist-500">
                    As ferramentas que o agente executar aparecem nesta lista,
                    em tempo real.
                  </p>
                </motion.div>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  <AnimatePresence initial={false}>
                    {activity.map((entry) => (
                      <ActivityRow key={entry.id} entry={entry} />
                    ))}
                  </AnimatePresence>
                </ul>
              )}
            </div>

            <div className="flex shrink-0 items-center border-t border-white/[0.04] px-3 py-2 text-[10.5px] text-mist-500">
              <span>
                {activity.length}{" "}
                {activity.length === 1 ? "evento" : "eventos"}
              </span>
            </div>
          </motion.aside>
        ) : (
          <Dock
            running={running}
            count={activity.length}
            onToggle={onToggle}
          />
        )}
      </AnimatePresence>
    </motion.div>
  );
}
