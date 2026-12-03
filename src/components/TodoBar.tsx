import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { collapse, quick } from "../lib/motion";
import {
  currentTask,
  isAbandoned,
  shouldShowTodoBar,
  todoProgress,
  visiblePhases,
} from "../lib/todos";
import type { TodoPhase } from "../types";
import { Icon } from "./icons";

/**
 * Plano fixado acima do composer, como no OMP.
 *
 * Enquanto há tarefas em andamento ele fica visível; concluído, recolhe para
 * uma linha só (e pode ser dispensado). O detalhe completo continua na lateral
 * de Atividade — aqui é só o acompanhamento imediato.
 */
export function TodoBar({
  phases,
  running,
}: {
  phases: TodoPhase[];
  /** Turno em execução: interrompido, a barra não representa mais nada. */
  running: boolean;
}) {
  const [open, setOpen] = useState(true);
  const [dismissed, setDismissed] = useState(false);
  const visible = visiblePhases(phases);
  const stats = todoProgress(visible);
  const current = currentTask(visible);
  const finished = stats.done === stats.total;

  // Plano novo (com tarefa em aberto) volta a aparecer mesmo depois de
  // dispensado o anterior. O efeito fica antes do retorno antecipado: hooks
  // não podem ser condicionais.
  useEffect(() => {
    if (!finished) setDismissed(false);
  }, [finished]);

  // Sem execução, sem tarefas ou plano já dispensado: nada é renderizado e
  // nenhum espaço é reservado acima do campo.
  if (!shouldShowTodoBar(phases, running, dismissed)) return null;

  return (
    <div className="shrink-0 px-6">
    <motion.div
      layout="position"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 4 }}
      transition={quick}
      className="mx-auto mb-2 w-full max-w-[780px] overflow-hidden rounded-[10px] border border-white/[0.07] bg-ink-850/80"
    >
      <div className="flex items-center gap-2 px-2.5 py-1.5">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          aria-label="Plano de tarefas"
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <motion.span
            animate={{ rotate: open ? 90 : 0 }}
            transition={quick}
            className="flex shrink-0 text-mist-500"
          >
            <Icon name="chevron-right" size={9} />
          </motion.span>

          {finished ? (
            <Icon name="check" size={11} className="shrink-0 text-accent/80" />
          ) : (
            <Icon
              name="spinner"
              size={11}
              className="shrink-0 animate-spin-slow text-accent"
            />
          )}

          <span className="min-w-0 flex-1 truncate text-[11.5px] text-mist-200">
            {current?.content ??
              (finished ? "Tarefas concluídas" : "Plano de tarefas")}
          </span>

          <span className="shrink-0 tabular-nums text-[10px] text-mist-500">
            {stats.done}/{stats.total}
          </span>
        </button>

        {finished ? (
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Dispensar plano concluído"
            title="Dispensar"
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-mist-500 transition-colors hover:bg-white/[0.06] hover:text-mist-200"
          >
            <Icon name="close" size={10} />
          </button>
        ) : null}
      </div>

      {/* Progresso: uma linha fina, sempre visível. */}
      <div className="px-2.5">
        <span className="block h-[2px] overflow-hidden rounded-full bg-white/[0.08]">
          <motion.span
            animate={{ width: `${stats.percent}%` }}
            transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
            className={`block h-full rounded-full ${
              finished ? "bg-accent/60" : "bg-accent/80"
            }`}
          />
        </span>
      </div>

      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            key="tasks"
            variants={collapse}
            initial="hidden"
            animate="show"
            exit="exit"
            className="overflow-hidden"
          >
            <ul className="max-h-[160px] overflow-y-auto px-2.5 pb-2 pt-2">
              {visible.flatMap((phase) =>
                phase.tasks.map((task, index) => (
                  <li
                    key={`${phase.name}-${task.content}-${index}`}
                    className="flex items-start gap-2 py-0.5"
                  >
                    <span
                      aria-hidden="true"
                      className={`mt-[1px] flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[4px] border ${
                        isAbandoned(task)
                          ? "border-white/[0.12] text-mist-500"
                          : task.status === "completed"
                            ? "border-accent/50 bg-accent/15 text-accent"
                            : task.status === "in_progress"
                              ? "border-accent/60 bg-accent/10 text-accent"
                              : "border-white/[0.2] text-mist-500"
                      }`}
                    >
                      {isAbandoned(task) ? (
                        <Icon name="close" size={8} strokeWidth={2.4} />
                      ) : task.status === "completed" ? (
                        <Icon name="check" size={9} strokeWidth={2.4} />
                      ) : task.status === "in_progress" ? (
                        <Icon
                          name="spinner"
                          size={9}
                          className="animate-spin-slow"
                        />
                      ) : null}
                    </span>
                    <span
                      className={`min-w-0 flex-1 break-words text-[11px] leading-4 ${
                        isAbandoned(task) || task.status === "completed"
                          ? "text-mist-500 line-through"
                          : task.status === "in_progress"
                            ? "text-mist-100"
                            : "text-mist-300"
                      }`}
                    >
                      {task.content}
                    </span>
                  </li>
                )),
              )}
            </ul>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.div>
    </div>
  );
}
