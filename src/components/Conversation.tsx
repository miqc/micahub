import { AnimatePresence, motion } from "motion/react";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { toolsSince } from "../lib/activity";
import { mergeChanges } from "../lib/conversation";
import { collapse, fadeUp, popIn, quick, transition } from "../lib/motion";
import type { ActivityEntry, ChatMessage, FileChange } from "../types";
import { Icon } from "./icons";

function formatDuration(ms: number) {
  const total = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

const OP_LABEL: Record<string, string> = {
  create: "criado",
  update: "editado",
  delete: "removido",
};

function traceDuration(entry: ActivityEntry) {
  if (!entry.endedAt) return null;
  const seconds = (entry.endedAt - entry.startedAt) / 1000;
  return seconds < 1 ? "<1s" : `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
}

/**
 * Ferramentas do turno corrente, exibidas junto da resposta que ainda chega.
 * O painel lateral guarda o histórico completo; aqui fica só o que está
 * acontecendo agora, para não abrir o painel a cada chamada.
 */
function ToolTrace({ entries }: { entries: ActivityEntry[] }) {
  const visible = entries.slice(-4);
  const hidden = entries.length - visible.length;
  const running = entries.filter((entry) => entry.status === "running").length;

  return (
    <motion.div
      layout
      variants={fadeUp}
      initial="hidden"
      animate="show"
      exit="exit"
      className="ml-9 flex flex-col gap-1.5 rounded-[10px] border border-white/[0.05] bg-ink-900/50 px-3 py-2"
    >
      <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-mist-500">
        {running > 0 ? (
          <Icon name="spinner" size={9} className="animate-spin-slow" />
        ) : (
          <Icon name="check" size={9} className="text-accent/70" />
        )}
        {running > 0 ? "Executando ferramentas" : "Ferramentas do turno"}
        {hidden > 0 ? (
          <span className="ml-auto font-normal normal-case tracking-normal text-mist-500">
            +{hidden} anteriores
          </span>
        ) : null}
      </div>
      <ul className="flex flex-col gap-1">
        <AnimatePresence initial={false}>
        {visible.map((entry) => {
          const duration = traceDuration(entry);
          return (
            <motion.li
              key={entry.id}
              layout="position"
              initial={{ opacity: 0, y: 3 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -3 }}
              transition={quick}
              className="flex items-center gap-2 text-[11px]"
            >
              {/* Status troca de cor com transição; nada pisca ao concluir. */}
              <motion.span
                animate={{
                  backgroundColor:
                    entry.status === "running"
                      ? "rgb(110, 231, 160)"
                      : entry.status === "error"
                        ? "rgb(248, 113, 113)"
                        : entry.status === "done"
                          ? "rgba(110, 231, 160, 0.6)"
                          : "rgb(92, 92, 86)",
                  scale: entry.status === "running" ? 1.15 : 1,
                }}
                transition={quick}
                className="h-1.5 w-1.5 shrink-0 rounded-full"
              />
              <span
                className={`shrink-0 transition-colors ${
                  entry.status === "error" ? "text-red-300/90" : "text-mist-300"
                }`}
              >
                {entry.label ?? entry.name}
              </span>
              {entry.detail ? (
                <span
                  title={entry.detail}
                  className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-mist-500"
                >
                  {entry.detail}
                </span>
              ) : (
                <span className="flex-1" />
              )}
              {duration ? (
                <motion.span
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  className="shrink-0 tabular-nums text-[10px] text-mist-500"
                >
                  {duration}
                </motion.span>
              ) : null}
            </motion.li>
          );
        })}
        </AnimatePresence>
      </ul>
    </motion.div>
  );
}

/**
 * Resumo do turno: quanto tempo o agente trabalhou, o estado final e quantos
 * arquivos (e linhas) ele mudou.
 */
function WorkSummary({
  workedMs,
  changes,
  aborted,
}: {
  workedMs?: number;
  changes: FileChange[];
  aborted?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const files = mergeChanges(changes);
  const added = files.reduce((total, change) => total + change.added, 0);
  const removed = files.reduce((total, change) => total + change.removed, 0);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-2xs">
        <span
          className={`flex items-center gap-1.5 rounded-md px-1.5 py-0.5 ${
            aborted
              ? "bg-amber-400/10 text-amber-300/90"
              : "bg-accent/10 text-accent/90"
          }`}
        >
          <Icon
            name={aborted ? "warning" : "check"}
            size={10}
            strokeWidth={1.9}
            className={aborted ? undefined : "animate-check-pop"}
          />
          {aborted ? "Interrompido" : "Concluído"}
        </span>

        {typeof workedMs === "number" ? (
          <span className="flex items-center gap-1 text-mist-500">
            <Icon name="clock" size={10} />
            {formatDuration(workedMs)}
          </span>
        ) : null}

        {files.length > 0 ? (
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
            className="flex items-center gap-1.5 rounded-md border border-white/[0.07] px-1.5 py-0.5 font-mono text-[10.5px] leading-4 transition-colors hover:border-white/[0.14] hover:bg-white/[0.04]"
          >
            <motion.span
              animate={{ rotate: open ? 90 : 0 }}
              transition={quick}
              className="flex shrink-0 text-mist-500"
            >
              <Icon name="chevron-right" size={9} />
            </motion.span>
            <span className="text-mist-300">
              {files.length} {files.length === 1 ? "arquivo" : "arquivos"}
            </span>
            <span className="text-accent/80">+{added}</span>
            <span className="text-red-300/80">−{removed}</span>
          </button>
        ) : null}
      </div>

      <AnimatePresence initial={false}>
        {open && files.length > 0 ? (
          <motion.ul
            variants={collapse}
            initial="hidden"
            animate="show"
            exit="exit"
            className="flex flex-col gap-0.5 overflow-hidden rounded-[10px] border border-white/[0.06] bg-ink-900/60 px-2.5 py-1.5"
          >
          {files.map((change, index) => (
            <motion.li
              key={`${change.path}-${index}`}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1, transition: { ...quick, delay: index * 0.02 } }}
              className="flex items-baseline gap-2 font-mono text-[10.5px] leading-4"
            >
              <span className="truncate text-mist-300" title={change.path}>
                {change.path.split(/[\\/]/).pop()}
              </span>
              <span className="ml-auto shrink-0 text-mist-500">
                {OP_LABEL[change.op] ?? "alterado"}
              </span>
              <span className="shrink-0 text-accent/80">+{change.added}</span>
              <span className="shrink-0 text-red-300/80">−{change.removed}</span>
            </motion.li>
          ))}
          </motion.ul>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function formatTime(value: number) {
  return new Date(value).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Negrito e código inline do texto do OMP. */
function renderInline(text: string): ReactNode[] {
  return text
    .split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g)
    .filter((part) => part.length > 0)
    .map((part, index) => {
      if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) {
        return (
          <code
            key={index}
            className="rounded border border-white/[0.07] bg-ink-800 px-1.5 py-[1px] font-mono text-[12px] text-mist-100"
          >
            {part.slice(1, -1)}
          </code>
        );
      }
      if (part.length > 4 && part.startsWith("**") && part.endsWith("**")) {
        return (
          <strong key={index} className="font-semibold text-mist-100">
            {part.slice(2, -2)}
          </strong>
        );
      }
      return <span key={index}>{part}</span>;
    });
}

/**
 * Raciocínio do modelo: começa aberto e acompanha o streaming.
 * Fechado manualmente pelo usuário, continua fechado.
 */
function ThinkingBlock({
  text,
  streaming,
  showCaret,
}: {
  text: string;
  streaming?: boolean;
  showCaret?: boolean;
}) {
  const [open, setOpen] = useState(true);
  const bodyRef = useRef<HTMLPreElement | null>(null);

  // Acompanha o texto que chega: sem isso, o raciocínio longo "congela" na
  // tela e o que é novo fica escondido acima/abaixo da área visível.
  useEffect(() => {
    if (!streaming || !open) return;
    const node = bodyRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [text, streaming, open]);

  return (
    <div className="overflow-hidden rounded-[10px] border border-white/[0.05] bg-ink-900/50">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-2xs text-mist-400 transition-colors hover:text-mist-200"
      >
        <motion.span
          animate={{ rotate: open ? 90 : 0 }}
          transition={quick}
          className="flex shrink-0"
        >
          <Icon name="chevron-right" size={9} />
        </motion.span>
        <Icon
          name="spark"
          size={10}
          className={`shrink-0 ${streaming ? "animate-pulse-soft text-accent/80" : "text-mist-500"}`}
        />
        <span className={streaming ? "text-accent/80" : undefined}>
          {streaming ? "Raciocinando…" : "Raciocínio do modelo"}
        </span>
      </button>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            key="thinking-body"
            variants={collapse}
            initial="hidden"
            animate="show"
            exit="exit"
            className="overflow-hidden"
          >
            <pre
              ref={bodyRef}
              className={`whitespace-pre-wrap break-words border-t border-white/[0.05] px-3 py-2.5 font-sans text-xs leading-5 text-mist-300 ${
                streaming ? "" : "max-h-64 overflow-y-auto"
              }`}
            >
              {text}
              {showCaret ? (
                <span className="ml-0.5 inline-block h-3 w-[2px] translate-y-[2px] animate-caret-blink bg-accent" />
              ) : null}
            </pre>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

/** Três bolinhas: antes do primeiro token de raciocínio ou de texto. */
function ThinkingDots() {
  return (
    <span
      className="inline-flex items-center gap-1 py-1.5"
      aria-label="Pensando"
    >
      {[0, 1, 2].map((index) => (
        <span
          key={index}
          className="h-1.5 w-1.5 animate-dot-bounce rounded-full bg-accent/80"
          style={{ animationDelay: `${index * 140}ms` }}
        />
      ))}
    </span>
  );
}

/** Avatar do agente: mesma marca da sidebar, para ancorar as respostas. */
function AgentAvatar() {
  return (
    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-white/[0.07] bg-ink-850">
      <span className="h-2 w-2 rotate-45 rounded-[2px] bg-accent/90" />
    </span>
  );
}

// `memo`: durante o streaming só a mensagem ao vivo muda de objeto; sem isso
// cada delta redesenhava todo o histórico da conversa.
const MessageItem = memo(function MessageItem({
  message,
}: {
  message: ChatMessage;
}) {
  const [copied, setCopied] = useState(false);

  if (message.role === "user") {
    return (
      <motion.div
        initial={{ opacity: 0, y: 8, scale: 0.995 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={transition}
        className="flex justify-end"
      >
        <div className="max-w-[80%] whitespace-pre-wrap break-words rounded-card rounded-br-md border border-white/[0.07] bg-ink-800 px-3.5 py-2.5 text-[13.5px] leading-6 text-mist-100">
          {message.text}
        </div>
      </motion.div>
    );
  }

  const hasText = message.text.trim().length > 0;

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={transition}
      className="group/msg flex gap-3"
    >
      <div className="pt-0.5">
        <AgentAvatar />
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            title={message.model ?? "OMP"}
            className="max-w-[240px] truncate text-[11.5px] font-semibold text-mist-200"
          >
            {message.model ?? "OMP"}
          </span>
          <span className="text-[10.5px] text-mist-500">
            {formatTime(message.at)}
          </span>
          <AnimatePresence initial={false} mode="popLayout">
            {message.streaming ? (
              <motion.span
                key="writing"
                initial={{ opacity: 0, x: -4 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -4 }}
                transition={quick}
                className="flex items-center gap-1 text-[10.5px] text-accent/80"
              >
                <Icon name="spinner" size={9} className="animate-spin-slow" />
                escrevendo
              </motion.span>
            ) : null}
          </AnimatePresence>
          {message.aborted ? (
            <motion.span
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={quick}
              className="rounded bg-amber-400/10 px-1.5 py-0.5 text-[10.5px] text-amber-300/90"
            >
              interrompido
            </motion.span>
          ) : null}

          {/* Copiar só aparece quando o texto está pronto: durante o streaming
              o conteúdo ainda muda e copiar seria enganoso. */}
          {hasText && !message.streaming ? (
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard
                  ?.writeText(message.text)
                  .then(() => setCopied(true))
                  .catch(() => undefined);
              }}
              aria-label={copied ? "Copiado" : "Copiar resposta"}
              title={copied ? "Copiado" : "Copiar resposta"}
              className="ml-auto flex h-6 items-center gap-1 rounded-md px-1.5 text-[10.5px] text-mist-500 opacity-0 transition-colors hover:bg-white/[0.05] hover:text-mist-200 focus-visible:opacity-100 group-hover/msg:opacity-100"
            >
              <AnimatePresence initial={false} mode="wait">
                {copied ? (
                  <motion.span
                    key="done"
                    variants={popIn}
                    initial="hidden"
                    animate="show"
                    exit="exit"
                    className="flex items-center gap-1 text-accent/90"
                  >
                    <Icon name="check" size={11} strokeWidth={2} />
                    copiado
                  </motion.span>
                ) : (
                  <motion.span
                    key="copy"
                    variants={popIn}
                    initial="hidden"
                    animate="show"
                    exit="exit"
                    className="flex items-center gap-1"
                  >
                    <Icon name="file" size={11} />
                    copiar
                  </motion.span>
                )}
              </AnimatePresence>
            </button>
          ) : null}
        </div>

        {typeof message.workedMs === "number" ||
        (message.fileChanges?.length ?? 0) > 0 ? (
          <WorkSummary
            workedMs={message.workedMs}
            changes={message.fileChanges ?? []}
            aborted={message.aborted}
          />
        ) : null}

        {message.thinking ? (
          <ThinkingBlock
            text={message.thinking}
            streaming={message.streaming}
            showCaret={message.streaming && !hasText}
          />
        ) : null}

        {hasText ? (
          <div className="whitespace-pre-wrap break-words text-[13.5px] leading-6 text-mist-100">
            {renderInline(message.text)}
            {message.streaming ? (
              <span className="ml-0.5 inline-block h-3.5 w-[2px] translate-y-[2px] animate-caret-blink bg-accent" />
            ) : null}
          </div>
        ) : message.streaming && !message.thinking ? (
          <ThinkingDots />
        ) : null}

        {message.usage && !message.streaming ? (
          <div className="flex flex-wrap gap-3 text-[10.5px] text-mist-500">
            <span>{message.usage.total.toLocaleString("pt-BR")} tokens</span>
            <span>US$ {message.usage.cost.toFixed(4)}</span>
            {message.stopReason && message.stopReason !== "stop" ? (
              <span>{message.stopReason}</span>
            ) : null}
          </div>
        ) : null}
      </div>
    </motion.div>
  );
});

export function Conversation({
  messages,
  activity,
}: {
  messages: ChatMessage[];
  activity: ActivityEntry[];
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickToBottom = useRef(true);
  const last = messages[messages.length - 1];
  const turnTools =
    last?.role === "assistant" && last.streaming
      ? toolsSince(activity, last.at)
      : [];

  // Rolagem direta no contêiner (sem `scrollIntoView`, que percorre os
  // ancestrais a cada token) e só quando o usuário está no fim da conversa.
  useEffect(() => {
    const node = scrollRef.current;
    if (!node || !stickToBottom.current) return;
    node.scrollTop = node.scrollHeight;
  }, [messages.length, last?.text.length, last?.thinking?.length, turnTools.length]);

  return (
    <div
      ref={scrollRef}
      onScroll={() => {
        const node = scrollRef.current;
        if (!node) return;
        stickToBottom.current =
          node.scrollHeight - node.scrollTop - node.clientHeight < 80;
      }}
      className="min-h-0 flex-1 overflow-y-auto"
    >
      <div className="mx-auto flex max-w-[780px] flex-col gap-7 px-6 py-7">
        {messages.map((message) => (
          <MessageItem key={message.id} message={message} />
        ))}
        <AnimatePresence initial={false}>
          {turnTools.length > 0 ? (
            <ToolTrace key="trace" entries={turnTools} />
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}
