import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { traceEntries } from "../lib/activity";
import { quick } from "../lib/motion";
import type { ActivityEntry } from "../types";
import { Icon } from "./icons";
import { ToolBlock } from "./ToolBlock";

/**
 * Cascata de ferramentas do turno.
 *
 * Um passo por ferramenta, em ordem cronológica, ligados por um trilho
 * vertical — o fluxo do turno de cima para baixo, como no OMP. Cada passo
 * nasce expandido, com comando/código, diff e saída; o cabeçalho do grupo só
 * informa quantas ferramentas rodaram, o tempo total e se algo falhou, e
 * recolhe/expande todos os passos de uma vez.
 */
export function TurnActivity({
  entries,
  running,
}: {
  entries: ActivityEntry[];
  /** O turno ainda está em andamento. */
  running?: boolean;
}) {
  /** Recolhimento do grupo inteiro (cada passo ainda pode ser fechado só). */
  const [collapsed, setCollapsed] = useState(false);
  /** Exceções por passo: o que o usuário abriu/fechou à mão. */
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});

  const trace = traceEntries(entries);
  if (trace.length === 0) return null;

  const failed = trace.some((entry) => entry.status === "error");
  const started = Math.min(...trace.map((entry) => entry.startedAt));
  const ended = Math.max(...trace.map((entry) => entry.endedAt ?? Date.now()));
  const seconds = Math.max(0, (ended - started) / 1000);
  // Um carimbo absurdo (relógio ajustado, dado importado) não vira "300000m":
  // acima de um dia, o total é omitido.
  const total =
    seconds > 86_400
      ? null
      : seconds < 1
        ? `${Math.round(seconds * 1000)}ms`
        : seconds < 60
          ? `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`
          : `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;

  const isOpen = (id: string) => overrides[id] ?? !collapsed;

  return (
    <div className="flex flex-col">
      <button
        type="button"
        onClick={() => {
          setCollapsed((value) => !value);
          setOverrides({});
        }}
        aria-expanded={!collapsed}
        className="group/activity flex w-full items-center gap-1.5 rounded-[7px] py-0.5 text-left text-[11.5px] leading-5 text-mist-400 transition-colors hover:text-mist-200"
      >
        {running ? (
          <Icon
            name="spinner"
            size={10}
            className="shrink-0 animate-spin-slow text-accent/80"
          />
        ) : failed ? (
          <Icon name="warning" size={10} className="shrink-0 text-amber-300/90" />
        ) : (
          <Icon name="check" size={10} className="shrink-0 text-accent/60" />
        )}
        <span className="shrink-0">
          {trace.length} {trace.length === 1 ? "ferramenta" : "ferramentas"}
        </span>
        {total ? (
          <span className="shrink-0 tabular-nums text-mist-500">{total}</span>
        ) : null}
        {failed ? (
          <span className="shrink-0 rounded bg-red-400/10 px-1 text-[10px] text-red-300/90">
            falhou
          </span>
        ) : null}
        <span className="flex-1" />
        <motion.span
          animate={{ rotate: collapsed ? 0 : 90 }}
          transition={quick}
          className="flex shrink-0 text-mist-500"
        >
          <Icon name="chevron-right" size={9} />
        </motion.span>
      </button>

      <AnimatePresence initial={false}>
        {!collapsed ? (
          <motion.div
            key="cascade"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ ...quick, opacity: { duration: 0.12 } }}
            className="overflow-hidden"
          >
            {/* Trilho da cascata: atravessa todos os passos do turno. */}
            <div className="relative ml-[6px] mt-1 flex flex-col gap-1.5 border-l border-white/[0.07] pl-3.5">
              {trace.map((entry) => (
                <ToolBlock
                  key={entry.id}
                  entry={entry}
                  open={isOpen(entry.id)}
                  onToggle={() =>
                    setOverrides((current) => ({
                      ...current,
                      [entry.id]: !isOpen(entry.id),
                    }))
                  }
                />
              ))}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
