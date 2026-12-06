import { AnimatePresence, motion } from "motion/react";
import { useMemo, useState } from "react";
import { blockDiff, blockDuration, blockState } from "../lib/activity-blocks";
import { collapse, quick } from "../lib/motion";
import type { ActivityEntry } from "../types";
import { Icon, type IconName } from "./icons";

/** Linhas exibidas antes do "ver tudo" na saída. */
const PREVIEW_LINES = 10;
/** Caracteres exibidos antes do "ver tudo" na saída. */
const PREVIEW_CHARS = 1_200;
/** Altura máxima da saída já expandida (o resto rola dentro do bloco). */
const FULL_MAX_HEIGHT = 420;

/** Ícone do bloco, pela operação que a ferramenta faz. */
function iconFor(entry: ActivityEntry): IconName {
  switch (entry.name) {
    case "bash":
    case "shell":
    case "exec":
    case "run":
      return "terminal";
    case "write":
    case "create":
      return "plus";
    case "edit":
    case "patch":
    case "apply_patch":
    case "ast_edit":
      return "pencil";
    case "read":
    case "view":
      return "file";
    case "grep":
    case "search":
    case "find":
    case "glob":
      return "search";
    case "web_search":
    case "fetch":
    case "http":
      return "external";
    case "task":
    case "agent":
    case "delegate":
      return "layers";
    case "eval":
      return "code";
    case "todo":
      return "check";
    default:
      return "tools";
  }
}

/** Argumento textual da chamada, na ordem em que identifica a operação. */
function arg(entry: ActivityEntry, keys: string[]): string | null {
  const args = entry.args;
  if (!args || typeof args !== "object") return null;
  for (const key of keys) {
    const value = (args as Record<string, unknown>)[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return null;
}

/** Comando, código ou consulta que a ferramenta recebeu. */
function invocation(entry: ActivityEntry): { label: string; body: string } | null {
  switch (entry.name) {
    case "bash":
    case "shell":
    case "exec":
    case "run": {
      const command = arg(entry, ["command", "cmd", "script"]);
      return command ? { label: "Comando", body: command } : null;
    }
    case "eval": {
      const code = arg(entry, ["code", "script", "source"]);
      return code ? { label: "Código", body: code } : null;
    }
    case "write":
    case "create":
    case "edit":
    case "patch":
    case "apply_patch":
    case "ast_edit": {
      const path = arg(entry, ["path", "file_path"]);
      return path ? { label: "Arquivo", body: path } : null;
    }
    case "read":
    case "view": {
      const path = arg(entry, ["path", "file_path", "url"]);
      return path ? { label: "Caminho", body: path } : null;
    }
    case "grep":
    case "search":
    case "glob": {
      const pattern = arg(entry, ["pattern", "query", "glob"]);
      return pattern ? { label: "Consulta", body: pattern } : null;
    }
    case "web_search":
    case "fetch":
    case "web_fetch": {
      const query = arg(entry, ["query", "url"]);
      return query ? { label: "Consulta", body: query } : null;
    }
    case "task":
    case "agent": {
      const description = arg(entry, ["description", "prompt", "agent"]);
      return description ? { label: "Tarefa", body: description } : null;
    }
    default: {
      const target = entry.detail;
      return target ? { label: "Argumentos", body: target } : null;
    }
  }
}

/** Cor do nó da cascata, por estado da operação. */
function nodeTone(state: ReturnType<typeof blockState>) {
  switch (state) {
    case "running":
      return "bg-accent";
    case "error":
      return "bg-red-400/90";
    case "success":
      return "bg-accent/55";
    default:
      return "bg-mist-500/60";
  }
}

/** Superfície do cartão: erro e execução se distinguem sem gritar. */
function surface(state: ReturnType<typeof blockState>) {
  if (state === "error") {
    return "border-red-400/25 bg-red-400/[0.035]";
  }
  if (state === "running") {
    return "border-accent/25 bg-ink-900/60";
  }
  return "border-white/[0.06] bg-ink-900/50";
}

/** Título de seção dentro do bloco. */
function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="mb-1 text-[9.5px] font-semibold uppercase tracking-[0.12em] text-mist-500">
      {children}
    </p>
  );
}

/**
 * Bloco de uma ferramenta executada pelo agente.
 *
 * Mesma superfície do bloco de raciocínio (cartão arredondado com cabeçalho
 * clicável), para o chat ter um padrão só. O conteúdo é o que o OMP informa:
 * comando/código, diff de edição e saída — nada reconstruído.
 */
export function ToolBlock({
  entry,
  open,
  onToggle,
}: {
  entry: ActivityEntry;
  /** Controlado pelo grupo: recolher tudo afeta todos os passos. */
  open: boolean;
  onToggle: () => void;
}) {
  const [full, setFull] = useState(false);
  const state = blockState(entry);
  const duration = blockDuration(entry);
  const diff = blockDiff(entry);
  const call = useMemo(() => invocation(entry), [entry]);

  const output = entry.output?.trimEnd() ?? "";
  const lines = output ? output.split("\n").length : 0;
  const long = lines > PREVIEW_LINES || output.length > PREVIEW_CHARS;
  const shown =
    long && !full
      ? output.slice(0, PREVIEW_CHARS).split("\n").slice(0, PREVIEW_LINES).join("\n")
      : output;
  // O comando de uma linha já aparece no cabeçalho: repetir no corpo só
  // empurraria a saída para baixo.
  const repeatCall = Boolean(
    call && !(call.body === entry.target && !call.body.includes("\n")),
  );
  const isShell = ["bash", "shell", "exec", "run"].includes(entry.name);

  return (
    <div className="relative">
      {/* Nó da cascata: no trilho desenhado pelo grupo. */}
      <span
        aria-hidden
        className={`absolute -left-[17px] top-[15px] h-1.5 w-1.5 rounded-full ring-2 ring-ink-950 ${nodeTone(state)}`}
      />

      <div
        className={`overflow-hidden rounded-[10px] border transition-colors ${surface(state)}`}
      >
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex w-full items-center gap-2 px-2.5 py-2 text-left"
        >
          <span
            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[6px] border border-white/[0.06] bg-white/[0.03] ${
              state === "error"
                ? "text-red-300/90"
                : state === "running"
                  ? "text-accent/90"
                  : "text-mist-400"
            }`}
          >
            <Icon name={iconFor(entry)} size={11} />
          </span>
          <span
            className={`shrink-0 text-[11.5px] font-medium ${
              state === "error" ? "text-red-200/90" : "text-mist-200"
            }`}
          >
            {entry.label ?? entry.name}
          </span>
          {entry.target ? (
            <span
              title={entry.target}
              className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-mist-500"
            >
              {entry.target}
            </span>
          ) : (
            <span className="flex-1" />
          )}
          {diff ? (
            <span className="shrink-0 font-mono text-[10px]">
              <span className="text-accent/80">+{diff.added}</span>{" "}
              <span className="text-red-300/80">−{diff.removed}</span>
            </span>
          ) : null}
          {state === "running" ? (
            <Icon
              name="spinner"
              size={10}
              className="shrink-0 animate-spin-slow text-accent/80"
            />
          ) : state === "error" ? (
            <Icon name="warning" size={10} className="shrink-0 text-red-300/90" />
          ) : null}
          <span
            className="shrink-0 rounded bg-white/[0.04] px-1 font-mono text-[9.5px] uppercase tracking-wide text-mist-500"
            title={`Ferramenta: ${entry.name}`}
          >
            {entry.name}
          </span>
          {duration ? (
            <span className="shrink-0 tabular-nums text-[10px] text-mist-500">
              {duration}
            </span>
          ) : null}
          <motion.span
            animate={{ rotate: open ? 90 : 0 }}
            transition={quick}
            className="flex shrink-0 text-mist-500"
          >
            <Icon name="chevron-right" size={9} />
          </motion.span>
        </button>

        <AnimatePresence initial={false}>
          {open ? (
            <motion.div
              key="body"
              variants={collapse}
              initial="hidden"
              animate="show"
              exit="exit"
              className="overflow-hidden"
            >
              <div className="flex flex-col gap-2.5 border-t border-white/[0.05] px-2.5 pb-2.5 pt-2">
                {repeatCall && call ? (
                  <section>
                    <SectionLabel>{call.label}</SectionLabel>
                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-[7px] border border-white/[0.04] bg-ink-950/70 px-2.5 py-2 font-mono text-[11px] leading-[1.6] text-mist-200">
                      {isShell ? `$ ${call.body}` : call.body}
                    </pre>
                  </section>
                ) : null}

                {entry.diff ? (
                  <section>
                    <SectionLabel>Alterações</SectionLabel>
                    <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-[7px] border border-white/[0.04] bg-ink-950/70 px-2.5 py-2 font-mono text-[11px] leading-[1.6] text-mist-300">
                      {entry.diff}
                    </pre>
                  </section>
                ) : null}

                {output ? (
                  <section>
                    <div className="mb-1 flex items-baseline gap-2">
                      <SectionLabel>
                        {state === "running" ? "Saída" : "Resultado"}
                      </SectionLabel>
                      {long ? (
                        <span className="text-[9.5px] text-mist-500/80">
                          {lines} linhas
                        </span>
                      ) : null}
                    </div>
                    <pre
                      style={full ? { maxHeight: FULL_MAX_HEIGHT } : undefined}
                      className={`overflow-auto whitespace-pre-wrap break-words rounded-[7px] border border-white/[0.04] bg-ink-950/70 px-2.5 py-2 font-mono text-[11px] leading-[1.6] ${
                        state === "error" ? "text-red-200/90" : "text-mist-300"
                      }`}
                    >
                      {shown}
                    </pre>
                    {long ? (
                      <button
                        type="button"
                        onClick={() => setFull((value) => !value)}
                        className="mt-1.5 text-[10.5px] text-mist-500 transition-colors hover:text-mist-200"
                      >
                        {full
                          ? "Mostrar menos"
                          : `Ver saída completa (${lines} linhas)`}
                      </button>
                    ) : null}
                  </section>
                ) : state === "running" ? (
                  <p className="flex items-center gap-1.5 text-[11px] text-mist-500">
                    <span className="h-1 w-1 animate-pulse-soft rounded-full bg-accent" />
                    Executando…
                  </p>
                ) : null}
              </div>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}
