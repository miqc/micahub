import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { collapse, quick } from "../lib/motion";
import { currentTask, hasTasks, todoProgress, visiblePhases } from "../lib/todos";
import type { TodoPhase, TodoTask } from "../types";
import { Icon } from "./icons";

const TASK_STATE = {
  abandoned: {
    box: "border-white/[0.12] text-mist-500",
    text: "text-mist-500 line-through",
  },
  completed: {
    box: "border-accent/50 bg-accent/15 text-accent",
    text: "text-mist-500 line-through",
  },
  in_progress: {
    box: "border-accent/60 bg-accent/10 text-accent",
    text: "text-mist-100",
  },
  pending: { box: "border-white/[0.2] text-mist-500", text: "text-mist-300" },
} as const;

function stateOf(status: string): keyof typeof TASK_STATE {
  if (status === "abandoned" || status === "dropped") return "abandoned";
  if (status === "completed") return "completed";
  if (status === "in_progress") return "in_progress";
  return "pending";
}

function TaskRow({ task, running }: { task: TodoTask; running: boolean }) {
  const state = stateOf(task.status);
  // Turno interrompido: a tarefa não está mais em execução, então não gira.
  const active = state === "in_progress" && running;
  const tone = TASK_STATE[state];
  return (
    <li className="flex items-start gap-2 py-0.5">
      <span
        aria-hidden="true"
        className={`mt-[1px] flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[4px] border ${tone.box}`}
      >
        {state === "abandoned" ? (
          <Icon name="close" size={8} strokeWidth={2.4} />
        ) : state === "completed" ? (
          <Icon name="check" size={9} strokeWidth={2.4} />
        ) : active ? (
          <Icon name="spinner" size={9} className="animate-spin-slow" />
        ) : state === "in_progress" ? (
          <Icon name="dot" size={9} />
        ) : null}
      </span>
      <span
        className={`min-w-0 flex-1 break-words text-[11px] leading-4 ${
          active ? tone.text : state === "in_progress" ? "text-mist-300" : tone.text
        }`}
        title={task.content}
      >
        {task.content}
      </span>
    </li>
  );
}

/**
 * Plano do agente na lateral de Atividade.
 *
 * As tarefas não são editáveis: quem as mantém é a ferramenta `todo` do OMP. A
 * interação aqui é acompanhar — expandir/recolher fases e ver o progresso em
 * tempo real, atualizado a cada chamada da ferramenta.
 */
export function TodoPanel({
  phases,
  streaming,
}: {
  phases: TodoPhase[];
  streaming: boolean;
}) {
  const [open, setOpen] = useState(true);
  const [closed, setClosed] = useState<Record<string, boolean>>({});

  // Fase sem tarefa não é plano: o painel fica invisível.
  if (!hasTasks(phases)) return null;

  const visible = visiblePhases(phases);
  const stats = todoProgress(visible);
  const current = currentTask(visible);

  return (
    <section
      aria-label="Plano do agente"
      className="shrink-0 border-b border-white/[0.05]"
    >
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-white/[0.03]"
      >
        <motion.span
          animate={{ rotate: open ? 90 : 0 }}
          transition={quick}
          className="flex shrink-0 text-mist-500"
        >
          <Icon name="chevron-right" size={9} />
        </motion.span>
        <span className="text-[11px] font-semibold text-mist-100">Tarefas</span>
        <span className="tabular-nums text-[10px] text-mist-500">
          {stats.done}/{stats.total}
        </span>
        {stats.running > 0 ? (
          <span
            className={`ml-auto flex items-center gap-1 text-[10px] ${
              streaming ? "text-accent/90" : "text-mist-500"
            }`}
          >
            {streaming ? (
              <Icon name="spinner" size={9} className="animate-spin-slow" />
            ) : (
              <Icon name="dot" size={9} />
            )}
            {streaming ? "em andamento" : "interrompido"}
          </span>
        ) : (
          <span className="ml-auto text-[10px] text-mist-500">
            {stats.done === stats.total ? "concluído" : "aguardando"}
          </span>
        )}
      </button>

      <div className="px-3">
        <span className="block h-[2px] overflow-hidden rounded-full bg-white/[0.08]">
          <motion.span
            animate={{ width: `${stats.percent}%` }}
            transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
            className="block h-full rounded-full bg-accent/70"
          />
        </span>
      </div>

      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            key="todos"
            variants={collapse}
            initial="hidden"
            animate="show"
            exit="exit"
            className="overflow-hidden"
          >
            <div className="max-h-[260px] overflow-y-auto px-3 pb-2 pt-2">
              {current ? (
                <p
                  className={`mb-2 flex items-start gap-1.5 rounded-[8px] px-2 py-1 text-[10.5px] leading-4 ${
                    streaming
                      ? "bg-accent/[0.06] text-accent/90"
                      : "bg-white/[0.04] text-mist-400"
                  }`}
                >
                  {streaming ? (
                    <Icon
                      name="spinner"
                      size={9}
                      className="mt-[3px] shrink-0 animate-spin-slow"
                    />
                  ) : (
                    <Icon name="dot" size={9} className="mt-[3px] shrink-0" />
                  )}
                  <span className="min-w-0 break-words">{current.content}</span>
                </p>
              ) : null}

              {visible.map((phase) => {
                const isClosed = closed[phase.name] ?? false;
                              const phaseDone = phase.tasks.filter(
                  (task) => task.status === "completed",
                ).length;
                return (
                  <div key={phase.name} className="mb-1.5 last:mb-0">
                    <button
                      type="button"
                      onClick={() =>
                        setClosed((prev) => ({
                          ...prev,
                          [phase.name]: !isClosed,
                        }))
                      }
                      aria-expanded={!isClosed}
                      className="flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left transition-colors hover:bg-white/[0.04]"
                    >
                      <motion.span
                        animate={{ rotate: isClosed ? 0 : 90 }}
                        transition={quick}
                        className="flex shrink-0 text-mist-500"
                      >
                        <Icon name="chevron-right" size={8} />
                      </motion.span>
                      <span className="min-w-0 flex-1 truncate text-[10.5px] font-medium uppercase tracking-[0.08em] text-mist-400">
                        {phase.name || "Tarefas"}
                      </span>
                      <span className="shrink-0 tabular-nums text-[9.5px] text-mist-500">
                        {phaseDone}/{phase.tasks.length}
                      </span>
                    </button>
                    {!isClosed ? (
                      <ul className="mt-0.5 pl-[18px]">
                        {phase.tasks.map((task, index) => (
                          <TaskRow
                            key={`${task.content}-${index}`}
                            task={task}
                            running={streaming}
                          />
                        ))}
                      </ul>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </section>
  );
}
