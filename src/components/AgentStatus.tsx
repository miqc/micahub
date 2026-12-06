import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { runningActivity } from "../lib/activity";
import { fadeIn, quick } from "../lib/motion";
import type { ActivityEntry } from "../types";
import { Icon } from "./icons";

/** Fase do turno quando nenhuma ferramenta está em execução. */
export type AgentPhase = "waiting" | "thinking" | "writing";

const PHASE_TEXT: Record<AgentPhase, string> = {
  waiting: "Aguardando o modelo",
  thinking: "Raciocinando",
  writing: "Escrevendo resposta",
};

/**
 * Status do turno acima do campo de digitação.
 *
 * Mostra a operação real que o OMP está executando naquele instante — a
 * intenção declarada pela ferramenta quando existe ("Asking vision about nav
 * position") ou o rótulo derivado do nome e dos argumentos. Entre uma
 * ferramenta e outra, acompanha a fase do turno (pensando, escrevendo) e o
 * tempo decorrido, para a espera nunca ser silenciosa.
 */
export function AgentStatus({
  entries,
  active,
  phase,
  startedAt,
}: {
  entries: ActivityEntry[];
  /** Turno em andamento (enviando ou recebendo). */
  active: boolean;
  phase: AgentPhase;
  /** Início do turno, para o contador. */
  startedAt: number | null;
}) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  // Só uma operação em execução vira o texto: entre ferramentas o agente está
  // esperando o modelo, e repetir a última operação concluída mentiria sobre
  // o que está acontecendo agora.
  const running = runningActivity(entries);
  const text = running
    ? (running.statusText ?? running.label ?? running.name)
    : PHASE_TEXT[phase];
  const detail = running?.detail ?? null;
  const seconds =
    active && startedAt ? Math.max(0, Math.floor((now - startedAt) / 1000)) : 0;

  return (
    // Altura animada: sem turno em andamento a linha não ocupa espaço, então o
    // campo de digitação não fica com um vão vazio acima dele. Os 20 px da
    // linha + 6 px de respiro mantêm a distância até o campo constante.
    <motion.div
      animate={{ height: active ? 26 : 0 }}
      initial={false}
      transition={quick}
      className="overflow-hidden px-4 pb-1.5"
    >
      <AnimatePresence initial={false} mode="wait">
        {active ? (
          <motion.div
            key="status"
            variants={fadeIn}
            initial="hidden"
            animate="show"
            exit="exit"
            className="flex items-center gap-1.5 text-[11px] leading-5"
          >
            {/* O ícone fica pendurado à esquerda (na borda do campo) para o
                texto começar exatamente onde começa o texto do campo de
                digitação: o status lê como continuação do compositor, não
                como um bloco deslocado. */}
            <Icon
              name="spinner"
              size={10}
              className="-ml-[15px] shrink-0 animate-spin-slow text-accent/80"
            />
            <span className="min-w-0 shrink truncate text-mist-400">{text}</span>
            {detail ? (
              <span
                title={detail}
                className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-mist-500"
              >
                {detail}
              </span>
            ) : (
              <span className="flex-1" />
            )}
            {seconds >= 1 ? (
              <motion.span
                key={seconds}
                initial={{ opacity: 0.5 }}
                animate={{ opacity: 1 }}
                transition={quick}
                className="shrink-0 tabular-nums text-[10.5px] text-mist-500"
              >
                {seconds}s
              </motion.span>
            ) : null}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.div>
  );
}
