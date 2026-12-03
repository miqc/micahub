import { AnimatePresence, motion } from "motion/react";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { mergeChanges } from "../lib/conversation";
import { collapse, popIn, quick, transition } from "../lib/motion";
import type { ActivityEntry, ChatMessage, FileChange } from "../types";
import { Icon } from "./icons";
import { ActivityBlock } from "./ActivityBlock";
import { Markdown } from "./Markdown";

/** Quantas mensagens do usuário cabem na linha do tempo lateral. */
const MAX_TIMELINE_DOTS = 12;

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
 * Atividades do turno corrente, exibidas junto da resposta que ainda chega.
 *
 * O painel lateral guarda o histórico completo; aqui ficam os blocos do turno
 * ao vivo — o mesmo componente, em versão compacta, para não abrir o painel a
 * cada ferramenta.
 */
function TurnActivity({
  entries,
  animate = true,
}: {
  entries: ActivityEntry[];
  /** Blocos já conhecidos (vindos da mensagem) entram sem animação. */
  animate?: boolean;
}) {
  const running = entries.filter((entry) => entry.status === "running").length;
  const visible = entries.slice(-6);
  const hidden = entries.length - visible.length;

  return (
    <div className="ml-9 flex flex-col gap-1">
      <div className="flex items-center gap-1.5 px-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-mist-500">
        {running > 0 ? (
          <Icon name="spinner" size={9} className="animate-spin-slow" />
        ) : (
          <Icon name="check" size={9} className="text-accent/70" />
        )}
        {running > 0 ? "Executando" : "Atividades do turno"}
        {hidden > 0 ? (
          <span className="ml-auto font-normal normal-case tracking-normal text-mist-500">
            +{hidden} anteriores
          </span>
        ) : null}
      </div>
      {visible.map((entry) => (
        <ActivityBlock key={entry.id} entry={entry} compact animate={animate} />
      ))}
    </div>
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
  // Histórico abre recolhido; raciocínio que chega ao vivo abre e continua
  // aberto. Recolher sozinho no fim do turno encolhia a conversa de uma vez e
  // empurrava tudo para cima — quem decide é o usuário.
  const [open, setOpen] = useState(Boolean(streaming));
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
  blocks,
}: {
  message: ChatMessage;
  /** Atividades que aconteceram logo depois desta mensagem. */
  blocks?: ActivityEntry[];
}) {
  const [copied, setCopied] = useState(false);

  if (message.role === "user") {
    return (
      <motion.div
        data-message-id={message.id}
        initial={{ opacity: 0, y: 8, scale: 0.995 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={transition}
        className="flex justify-end"
      >
        <div className="flex max-w-[80%] flex-col gap-2 rounded-card rounded-br-md border border-white/[0.07] bg-ink-800 px-3.5 py-2.5">
          {message.images && message.images.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {message.images.map((image, index) => (
                <img
                  key={`${image.name}-${index}`}
                  src={`data:${image.mimeType};base64,${image.data}`}
                  alt={image.name}
                  className="max-h-[180px] max-w-[220px] rounded-[6px] border border-white/[0.08] object-cover"
                />
              ))}
            </div>
          ) : null}
          {message.text ? (
            <p className="whitespace-pre-wrap break-words text-[13.5px] leading-6 text-mist-100">
              {message.text}
            </p>
          ) : null}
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

        {message.thinking ? (
          <ThinkingBlock
            text={message.thinking}
            streaming={message.streaming}
            showCaret={message.streaming && !hasText}
          />
        ) : null}

        {hasText ? (
          <div className="break-words text-[13.5px] leading-6 text-mist-100">
            <Markdown text={message.text} />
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

        {blocks && blocks.length > 0 ? (
          <TurnActivity entries={blocks} animate={!message.turnActivity} />
        ) : null}

        {/* Resumo por último: entra no fim do bloco, sem empurrar o que já
            estava na tela para cima quando o turno fecha. */}
        {typeof message.workedMs === "number" ||
        (message.fileChanges?.length ?? 0) > 0 ? (
          <WorkSummary
            workedMs={message.workedMs}
            changes={message.fileChanges ?? []}
            aborted={message.aborted}
          />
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
  const contentRef = useRef<HTMLDivElement | null>(null);
  // Colado no fim? Só o usuário descola. Espelhado em estado porque o botão
  // "descer" depende disso.
  const pinned = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  // Última posição que nós mesmos escrevemos. O evento de scroll chega
  // atrasado, depois de o conteúdo já ter crescido; comparar com este valor
  // evita interpretar a rolagem automática como "o usuário subiu".
  const writtenTop = useRef(0);
  // Frame pendente da re-fixação: várias mudanças no mesmo tick viram uma só.
  const followFrame = useRef<number | null>(null);

  // Blocos ao vivo: o que ainda não foi congelado em nenhuma mensagem.
  //
  // Não dá para amarrar isso a `message.streaming`: o OMP fecha a mensagem
  // antes de executar as ferramentas, então o turno continua ativo com a
  // última mensagem já concluída. O critério correto é o turno estar rodando.
  /**
   * Blocos agrupados pela mensagem em que começaram.
   *
   * Um turno tem várias mensagens do assistente (texto, ferramentas, texto
   * final). Ancorar cada bloco na mensagem que estava em cena preserva a ordem
   * cronológica e mantém a resposta final como última coisa da conversa.
   * Vale para blocos ao vivo e para os já congelados no turno.
   */
  const blocksByMessage = useMemo(() => {
    const groups = new Map<string, ActivityEntry[]>();
    const add = (entry: ActivityEntry) => {
      const key = entry.afterMessageId ?? "";
      const list = groups.get(key);
      if (list) list.push(entry);
      else groups.set(key, [entry]);
    };

    const storedIds = new Set<string>();
    for (const message of messages) {
      for (const entry of message.turnActivity ?? []) {
        storedIds.add(entry.id);
        if (entry.name === "todo") continue;
        add(entry);
      }
    }
    for (const entry of activity) {
      if (entry.kind !== "tool" || storedIds.has(entry.id)) continue;
      // O plano tem painel próprio: não vira bloco no chat.
      if (entry.name === "todo") continue;
      add(entry);
    }
    return groups;
  }, [activity, messages]);

  // Blocos sem âncora caem na última mensagem do assistente.
  const lastAssistantId = [...messages]
    .reverse()
    .find((message) => message.role === "assistant")?.id;

  /**
   * Rolagem automática enquanto o usuário está no fim.
   *
   * O conteúdo cresce por muitos caminhos (token do streaming, saída de
   * ferramenta, bloco expandindo, imagem carregando). Em vez de listar cada
   * causa nas dependências, um `ResizeObserver` no conteúdo acompanha qualquer
   * mudança de altura — e nada acontece quando o usuário rolou para cima.
   */
  useEffect(() => {
    const node = scrollRef.current;
    const content = contentRef.current;
    if (!node || !content) return;

    /**
     * Fixa no fim e confere depois do paint.
     *
     * A altura pode crescer entre o commit do React e o layout final (blocos
     * entrando juntos, markdown, fontes). Por isso a correção se repete por
     * alguns frames até a distância até o fim zerar — sem laço infinito.
     */
    const follow = (attempt = 0) => {
      if (!pinned.current) return;
      if (attempt === 0) {
        if (followFrame.current !== null) return;
        followFrame.current = requestAnimationFrame(() => {
          followFrame.current = null;
          follow(1);
        });
        return;
      }
      // `scrollTop = scrollHeight` deixa o navegador limitar ao máximo real.
      writtenTop.current = node.scrollHeight;
      node.scrollTop = node.scrollHeight;
      const gap = node.scrollHeight - node.scrollTop - node.clientHeight;
      if (gap > 1 && attempt < 4) {
        followFrame.current = requestAnimationFrame(() => {
          followFrame.current = null;
          follow(attempt + 1);
        });
      }
    };

    follow();
    // Observa o conteúdo e o próprio contêiner: além de crescimento, a
    // mudança de altura da janela precisa manter o fim visível.
    const observer = new ResizeObserver(() => follow());
    observer.observe(content);
    observer.observe(node);
    return () => {
      observer.disconnect();
      if (followFrame.current !== null) cancelAnimationFrame(followFrame.current);
      followFrame.current = null;
    };
  }, []);

  /**
   * Re-fixação após cada render.
   *
   * Vários blocos podem chegar no mesmo tick: cada um muda a altura e o
   * `ResizeObserver` só fala no fim do frame. Repetir aqui garante que o último
   * commit também termine com a vista no fim, sem depender da ordem em que os
   * observers rodam.
   */
  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (!node || !pinned.current) return;
    writtenTop.current = node.scrollHeight;
    node.scrollTop = node.scrollHeight;
  });

  /** Rola até o fim e volta a acompanhar. */
  const jumpToBottom = () => {
    const node = scrollRef.current;
    if (!node) return;
    pinned.current = true;
    setAtBottom(true);
    writtenTop.current = node.scrollHeight;
    node.scrollTop = node.scrollHeight;
  };

  // Linha do tempo: uma bolinha por mensagem do usuário, limitada às mais
  // recentes. `messages` já está em ordem cronológica.
  const userMessages = useMemo(
    () => messages.filter((message) => message.role === "user"),
    [messages],
  );
  const timeline = userMessages.slice(-MAX_TIMELINE_DOTS);

  const scrollToMessage = (id: string) => {
    const node = scrollRef.current;
    const target = node?.querySelector<HTMLElement>(`[data-message-id="${id}"]`);
    if (!node || !target) return;
    // Posição relativa ao conteúdo: `offsetTop` depende do ancestral
    // posicionado, então medimos pelos retângulos do alvo e do contêiner.
    const top =
      target.getBoundingClientRect().top -
      node.getBoundingClientRect().top +
      node.scrollTop -
      16;
    node.scrollTo({ top, behavior: "smooth" });
    pinned.current = false;
    setAtBottom(false);
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
    <div
      ref={scrollRef}
      onScroll={() => {
        const node = scrollRef.current;
        if (!node) return;
        // Evento causado pela nossa própria rolagem (ou pela rolagem
        // pendente de um frame anterior): não é o usuário saindo do fim.
        if (Math.abs(node.scrollTop - writtenTop.current) <= 2) return;
        const bottom =
          node.scrollHeight - node.scrollTop - node.clientHeight < 48;
        pinned.current = bottom;
        setAtBottom(bottom);
      }}
      className="min-h-0 flex-1 overflow-y-auto [overflow-anchor:none]"
    >
      <div
        ref={contentRef}
        className={`mx-auto flex max-w-[780px] flex-col gap-7 py-7 pl-6 ${
          timeline.length > 1 ? "pr-10" : "pr-6"
        }`}
      >
        {messages.map((message) => (
          <MessageItem
            key={message.id}
            message={message}
            blocks={
              message.role === "assistant"
                ? (blocksByMessage.get(message.id) ??
                  (message.id === lastAssistantId
                    ? blocksByMessage.get("")
                    : undefined))
                : undefined
            }
          />
        ))}
      </div>
    </div>

      {/* Linha do tempo: uma bolinha por mensagem enviada, das mais recentes.
          Clicar sobe até aquela mensagem; a quantidade é limitada para a
          coluna não virar uma régua infinita. */}
      {timeline.length > 1 ? (
        <nav
          aria-label="Ir para uma mensagem"
          // Afastado da barra de rolagem (10px) e do texto: as bolinhas ficam
          // numa coluna própria à direita.
          className="pointer-events-none absolute right-4 top-1/2 z-10 flex -translate-y-1/2 flex-col items-center gap-2"
        >
          {timeline.map((message, index) => {
            const isLast = index === timeline.length - 1;
            return (
              <button
                key={message.id}
                type="button"
                onClick={() => scrollToMessage(message.id)}
                title={message.text.slice(0, 80) || "Mensagem com imagem"}
                aria-label="Ir para mensagem"
                className={`pointer-events-auto rounded-full transition-all hover:scale-125 ${
                  isLast && atBottom
                    ? "h-2 w-2 bg-accent"
                    : "h-1.5 w-1.5 bg-white/[0.28] hover:bg-accent/80"
                }`}
              />
            );
          })}
        </nav>
      ) : null}

      {/* Voltar ao fim: só aparece quando o usuário saiu do fim da conversa. */}
      <AnimatePresence>
        {!atBottom ? (
          <motion.button
            key="jump"
            type="button"
            onClick={jumpToBottom}
            aria-label="Ir para o fim da conversa"
            title="Ir para o fim"
            initial={{ opacity: 0, y: 6, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.9 }}
            transition={quick}
            className="absolute bottom-4 left-1/2 z-10 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-white/[0.1] bg-ink-800 text-mist-300 shadow-pop transition-colors hover:border-white/[0.18] hover:text-mist-100"
          >
            <Icon name="chevron-down" size={14} />
          </motion.button>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
