import { motion } from "motion/react";
import { memo, useState } from "react";
import {
  blockDiff,
  blockDuration,
  blockState,
} from "../lib/activity-blocks";
import { quick } from "../lib/motion";
import type { ActivityBlockKind, ActivityEntry } from "../types";
import { Icon, type IconName } from "./icons";

/** Ícone por tipo de bloco. */
const ICON: Record<ActivityBlockKind, IconName> = {
  command: "terminal",
  code: "code",
  tool: "tools",
  build: "bolt",
  file: "file",
  status: "activity",
};

/** Cores por estado; nenhuma é saturada, todas dentro do tema. */
const STATE: Record<
  "running" | "success" | "error" | "pending",
  { dot: string; text: string; border: string }
> = {
  running: {
    dot: "bg-accent",
    text: "text-accent/90",
    border: "border-accent/20",
  },
  success: {
    dot: "bg-accent/60",
    text: "text-accent/80",
    border: "border-white/[0.06]",
  },
  error: {
    dot: "bg-red-400",
    text: "text-red-300/90",
    border: "border-red-400/25",
  },
  pending: {
    dot: "bg-ink-400",
    text: "text-mist-500",
    border: "border-white/[0.06]",
  },
};

const STATE_LABEL = {
  running: "em execução",
  success: "concluído",
  error: "falhou",
  pending: "pendente",
} as const;

/** Saída do comando/ferramenta, em fonte mono e com quebra preservada. */
function Output({ text }: { text: string }) {
  // Saídas longas ficam limitadas: o painel é de acompanhamento, não um
  // visualizador de log completo.
  const lines = text.split("\n");
  const clipped = lines.length > 24;
  const shown = clipped ? lines.slice(0, 24).join("\n") : text;

  return (
    <pre className="max-h-[180px] overflow-auto whitespace-pre-wrap break-words rounded-md bg-ink-950/70 px-2 py-1.5 font-mono text-[10.5px] leading-4 text-mist-400">
      {shown}
      {clipped ? (
        <span className="text-mist-500">{`\n… ${lines.length - 24} linhas`}</span>
      ) : null}
    </pre>
  );
}

/**
 * Agent Activity Block.
 *
 * Um cartão compacto por operação: ícone do tipo, título, alvo, estado,
 * duração e, ao expandir, a saída (parcial durante a execução, final depois).
 * O corpo só aparece sob demanda para não ocupar altura no chat.
 */
export const ActivityBlock = memo(function ActivityBlock({
  entry,
  defaultOpen = true,
  compact = false,
  animate = true,
}: {
  entry: ActivityEntry;
  /** Blocos nascem abertos: a saída já aparece sem precisar clicar. */
  defaultOpen?: boolean;
  /** Versão enxuta usada dentro da mensagem em streaming. */
  compact?: boolean;
  /** `false` para blocos que já estavam na tela (troca ao fim do turno). */
  animate?: boolean;
}) {
  const state = blockState(entry);
  const tone = STATE[state];
  const duration = blockDuration(entry);
  const diff = blockDiff(entry);
  const output = entry.output?.trim() ?? "";
  // Só há corpo quando existe saída: o alvo já aparece no cabeçalho.
  const hasBody = Boolean(output);

  // Nasce aberto e permanece aberto: a saída chega dentro de um corpo que já
  // existe, então nada muda de estado nem anima altura no meio do turno. Só a
  // escolha manual do usuário recolhe o bloco.
  const [manual, setManual] = useState<boolean | null>(null);
  const open = manual ?? defaultOpen;

  const icon = ICON[entry.block ?? "tool"];

  return (
    <motion.div
      initial={animate ? { opacity: 0 } : false}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={quick}
      className={`overflow-hidden rounded-[10px] border bg-ink-850/70 ${tone.border}`}
    >
      <button
        type="button"
        onClick={() => setManual(!open)}
        aria-expanded={open}
        disabled={!hasBody}
        className={`flex w-full items-center gap-2 px-2.5 text-left transition-colors disabled:cursor-default ${
          compact ? "py-1.5" : "py-2"
        } ${hasBody ? "hover:bg-white/[0.03]" : ""}`}
      >
        <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
          <span
            className={state === "running" ? "text-accent/90" : "text-mist-400"}
          >
            <Icon name={icon} size={12} />
          </span>
          {/* Ponto de estado: pulsa só enquanto executa. */}
          <span
            className={`absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full ring-2 ring-ink-850 ${tone.dot} ${
              state === "running" ? "animate-pulse-soft" : ""
            }`}
          />
        </span>

        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-1.5">
            <span className="truncate text-[11.5px] font-medium text-mist-100">
              {entry.label ?? entry.name}
            </span>
            <span className={`shrink-0 text-[10px] ${tone.text}`}>
              {STATE_LABEL[state]}
            </span>
            {duration ? (
              <span className="shrink-0 text-[10px] tabular-nums text-mist-500">
                {duration}
              </span>
            ) : null}
            {diff ? (
              <span className="shrink-0 font-mono text-[10px]">
                <span className="text-accent/80">+{diff.added}</span>{" "}
                <span className="text-red-300/80">−{diff.removed}</span>
              </span>
            ) : null}
          </span>

          {entry.target ? (
            <span
              title={entry.target}
              className="mt-0.5 block truncate font-mono text-[10.5px] leading-4 text-mist-500"
            >
              {entry.target}
            </span>
          ) : null}
        </span>

        {hasBody ? (
          <motion.span
            animate={{ rotate: open ? 90 : 0 }}
            transition={quick}
            className="flex shrink-0 text-mist-500"
          >
            <Icon name="chevron-right" size={10} />
          </motion.span>
        ) : null}
      </button>

      {open && hasBody ? (
        <div className="border-t border-white/[0.05] px-2.5 py-2">
          <Output text={output} />
        </div>
      ) : null}
    </motion.div>
  );
});
