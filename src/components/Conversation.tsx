import { AnimatePresence, motion } from "motion/react";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toolsSince } from "../lib/activity";
import { useStickyScroll } from "../hooks/useStickyScroll";
import { Markdown } from "./Markdown";
import { MessageNav, NAV_WIDTH } from "./MessageNav";
import { FileCards } from "./FileCards";
import { TurnActivity } from "./TurnActivity";
import { mergeChanges } from "../lib/conversation";
import { collapse, popIn, quick, transition } from "../lib/motion";
import type { ActivityEntry, ChatMessage, FileChange, TurnFile } from "../types";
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

/** Avatar do agente: a marca do MicaHub, para ancorar as respostas. */
function AgentAvatar() {
  return (
    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-white/[0.07] bg-ink-850">
      <img
        src="/logo-micahub.png"
        alt=""
        aria-hidden="true"
        width={14}
        height={14}
        draggable={false}
        className="select-none object-contain"
      />
    </span>
  );
}

// `memo`: durante o streaming só a mensagem ao vivo muda de objeto; sem isso
// cada delta redesenhava todo o histórico da conversa.
const MessageItem = memo(function MessageItem({
  message,
  liveActivity,
  live,
  onOpenFile,
}: {
  message: ChatMessage;
  /** Atividades do turno em andamento (só na resposta que ainda chega). */
  liveActivity?: ActivityEntry[];
  /** O turno desta resposta ainda está em andamento. */
  live?: boolean;
  onOpenFile?: (file: TurnFile) => void;
}) {
  const [copied, setCopied] = useState(false);

  if (message.role === "user") {
    return (
      <motion.div
        initial={{ opacity: 0, y: 8, scale: 0.995 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={transition}
        data-nav-message={message.id}
        className="flex justify-end"
      >
        <div className="max-w-[80%] whitespace-pre-wrap break-words rounded-card rounded-br-md border border-white/[0.07] bg-ink-800 px-3.5 py-2.5 text-[13.5px] leading-6 text-mist-100">
          {message.images && message.images.length > 0 ? (
            <div className="mb-2 flex flex-wrap gap-2">
              {message.images.map((image, index) => (
                <img
                  key={`${image.name}-${index}`}
                  src={`data:${image.mimeType};base64,${image.data}`}
                  alt={image.name}
                  title={image.name}
                  className="max-h-40 max-w-full rounded-[8px] border border-white/[0.07] object-contain"
                />
              ))}
            </div>
          ) : null}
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

        <TurnActivity
          entries={liveActivity ?? message.turnActivity ?? []}
          running={live}
        />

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
          <div className="min-w-0">
            <Markdown text={message.text} streaming={message.streaming} />
          </div>
        ) : message.streaming && !message.thinking ? (
          <ThinkingDots />
        ) : null}

        <FileCards files={message.files} onOpen={onOpenFile} />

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
  turnActive = false,
  onOpenFile,
}: {
  messages: ChatMessage[];
  activity: ActivityEntry[];
  /**
   * O turno ainda está em andamento.
   *
   * Não é o mesmo que "a mensagem está em streaming": o OMP encerra a
   * mensagem do assistente **antes** de executar as ferramentas, então é este
   * sinal que mantém a atividade visível enquanto o agente edita ou roda
   * comandos.
   */
  turnActive?: boolean;
  /** Abre um arquivo gerado no Preview do MicaHub (quando compatível). */
  onOpenFile?: (file: TurnFile) => void;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  // Largura da barra nativa: o navegador de marcadores fica encostado à
  // esquerda dela, e não sobre ela. Medida do próprio contêiner (a diferença
  // entre a caixa e a área interna é o espaço que a barra ocupa).
  const [gutter, setGutter] = useState(0);
  const hasNav = messages.some((message) => message.role === "user");
  const last = messages[messages.length - 1];

  // Acompanhamento do fim: gesto do usuário + reposição a cada quadro
  // enquanto o turno corre. Ver `useStickyScroll`.
  const streaming = messages.some((message) => message.streaming);
  const { showJump, jumpToEnd, reset: resetScroll } = useStickyScroll(
    scrollRef,
    contentRef,
    turnActive || streaming,
  );

  // Trocar de conversa começa no fim, acompanhando a nova resposta.
  const conversationKey = `${messages[0]?.id ?? ""}|${messages.length === 0 ? "vazia" : ""}`;
  useEffect(() => {
    resetScroll();
  }, [conversationKey, resetScroll]);

  // Largura da barra de rolagem: a diferença entre a caixa e a área interna.
  // `scrollbar-gutter: stable` mantém o espaço reservado desde o primeiro
  // quadro (o conteúdo não desliza quando a barra aparece) e a medida vale
  // mesmo com a conversa curta. A observação cobre tema do sistema e zoom.
  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const measure = () => {
      const next = Math.max(0, node.offsetWidth - node.clientWidth);
      setGutter((current) => (current === next ? current : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  // Coluna do navegador + barra de rolagem: o que o conteúdo não ocupa.
  const rightInset = gutter + (hasNav ? NAV_WIDTH : 0);

  return (
    // O navegador fica fora do contêiner de rolagem, mas posicionado à
    // esquerda da barra nativa: a barra continua sendo a única da conversa e
    // os marcadores não a cobrem.
    <div className="relative flex min-h-0 flex-1">
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto"
        style={{ scrollbarGutter: "stable" }}
      >
        {/* Reserva a coluna dos marcadores: o texto nunca passa por baixo
            deles, e a barra de rolagem fica à direita da reserva. */}
        <div className={hasNav ? "pr-10" : undefined}>
          <div
            ref={contentRef}
            className="mx-auto flex max-w-[780px] flex-col gap-7 px-6 py-7"
          >
            {messages.map((message) => (
              <MessageItem
                key={message.id}
                message={message}
                // Ferramentas do turno em andamento entram na própria
                // resposta, como no OMP; as do turno fechado vêm congeladas
                // em `turnActivity`.
                liveActivity={
                  turnActive && message.id === last?.id && message.role === "assistant"
                    ? toolsSince(activity, message.at)
                    : undefined
                }
                live={turnActive && message.id === last?.id}
                onOpenFile={onOpenFile}
              />
            ))}
          </div>
        </div>
      </div>

      {/* Centralizado na coluna de mensagens (`rightInset` reserva a coluna
          do navegador e a barra de rolagem), acima do campo de digitação. */}
      <div
        className="pointer-events-none absolute bottom-3 left-0 z-10 flex justify-center"
        style={{ right: rightInset }}
      >
        <AnimatePresence initial={false}>
          {showJump ? (
            <motion.button
              type="button"
              key="jump"
              variants={popIn}
              initial="hidden"
              animate="show"
              exit="exit"
              onClick={jumpToEnd}
              aria-label="Ir para a mensagem mais recente"
              title="Ir para a mensagem mais recente"
              className="pointer-events-auto flex h-8 w-8 items-center justify-center rounded-full border border-white/[0.09] bg-ink-850/90 text-mist-300 shadow-pop backdrop-blur transition-colors hover:border-white/[0.16] hover:bg-ink-800 hover:text-mist-100"
            >
              <Icon name="arrow-down" size={14} />
            </motion.button>
          ) : null}
        </AnimatePresence>
      </div>

      {/* Encostado à esquerda da barra de rolagem, sem rolar com o conteúdo. */}
      {hasNav ? (
        <div
          className="absolute inset-y-0 z-10 flex"
          style={{ right: gutter }}
        >
          <MessageNav scrollRef={scrollRef} messages={messages} />
        </div>
      ) : null}
    </div>
  );
}
