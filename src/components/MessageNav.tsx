import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useMemo, useState, type RefObject } from "react";
import { buildNavMarkers } from "../lib/nav";
import { EASE, quick } from "../lib/motion";
import type { ChatMessage } from "../types";

/** Largura da coluna dos marcadores (reservada ao lado da barra de rolagem). */
export const NAV_WIDTH = 40;
/** Comprimento do traço em repouso; a expansão cresce a partir dele. */
const DASH = 12;
/** Altura da faixa de cada marcador (traço + respiro). */
const SLOT = 10;
/** Crescimento máximo do traço do marcador sob o cursor. */
const HOVER_GROWTH = 10;
/** Marcadores de distância que ainda encurtam a partir do cursor. */
const STAIR_REACH = 4;
/** Deslocamento horizontal por marcador de distância. */
const STAIR_STEP = 1.5;

/**
 * Deslocamento de um marcador em relação ao que está sob o cursor.
 *
 * A escadinha nasce do marcador apontado: o traço dele é o mais longo, os
 * vizinhos encurtam conforme a distância, e o conjunto se inclina — os de cima
 * para a direita, os de baixo para a esquerda. Como tudo é calculado a partir
 * de `hover`, a inclinação se reorganiza em torno do cursor em vez de repetir
 * uma rampa fixa.
 */
function stairFor(index: number, hover: number | null) {
  if (hover === null) return { growth: 0, x: 0, delay: 0 };
  const distance = index - hover;
  return {
    growth: Math.round(
      HOVER_GROWTH * Math.max(0, 1 - Math.abs(distance) / STAIR_REACH),
    ),
    x:
      -Math.max(-STAIR_REACH, Math.min(STAIR_REACH, distance)) * STAIR_STEP,
    delay: Math.min(Math.abs(distance), 6) * 0.008,
  };
}

/**
 * Navegador lateral da conversa: um marcador por mensagem do usuário.
 *
 * Fica fora do contêiner de rolagem, encostado à esquerda da barra nativa: a
 * barra continua sendo a única da conversa e os marcadores não a cobrem. A
 * mensagem ativa vem de um `IntersectionObserver` com uma faixa no topo da
 * área de leitura, então o destaque acompanha a rolagem manual sem recalcular
 * posições a cada quadro.
 */
export function MessageNav({
  scrollRef,
  messages,
}: {
  scrollRef: RefObject<HTMLDivElement | null>;
  messages: ChatMessage[];
}) {
  const reduce = useReducedMotion();
  const [activeId, setActiveId] = useState<string | null>(null);
  /** Índice do marcador sob o cursor; referência da escadinha. */
  const [hover, setHover] = useState<number | null>(null);
  const [openGroup, setOpenGroup] = useState<string | null>(null);

  // Só mensagens novas mudam a lista; cada token do streaming não remonta
  // marcadores nem o observador.
  const tailId = messages[messages.length - 1]?.id;
  const userMessages = useMemo(
    () =>
      messages
        .filter((message) => message.role === "user")
        .map((message) => ({ id: message.id, text: message.text })),
    [messages.length, tailId],
  );
  const markers = useMemo(() => buildNavMarkers(userMessages), [userMessages]);

  // O grupo aberto pode deixar de existir quando a conversa muda.
  useEffect(() => {
    setOpenGroup(null);
  }, [markers]);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container || userMessages.length === 0) {
      setActiveId(null);
      return;
    }

    const order = new Map(userMessages.map((message, index) => [message.id, index]));
    const inBand = new Set<string>();
    const above = new Set<string>();

    const publish = () => {
      // A mensagem ativa é a mais antiga ainda dentro da faixa (a que está na
      // linha de leitura), não a última visível: o destaque acompanha o que
      // o leitor está lendo e não pula para a mensagem seguinte.
      let best: string | null = null;
      for (const id of inBand) {
        if (best === null || (order.get(id) ?? 0) < (order.get(best) ?? 0)) best = id;
      }
      if (best === null) {
        // Faixa entre mensagens: vale a última que passou por ela.
        for (const id of above) {
          if (best === null || (order.get(id) ?? 0) > (order.get(best) ?? 0)) best = id;
        }
      }
      // Nada passou pela linha de leitura: a primeira mensagem é a referência.
      if (best === null) best = userMessages[0]?.id ?? null;
      if (best) setActiveId((current) => (current === best ? current : best));
    };

    let observer: IntersectionObserver | null = null;

    // Faixa dos 45% superiores da área de leitura: a mensagem que o leitor
    // está vendo. A margem vai em pixels porque percentual em `rootMargin` é
    // resolvido de forma inconsistente entre motores; a altura é medida.
    const watch = () => {
      observer?.disconnect();
      inBand.clear();
      above.clear();
      const band = Math.max(0, Math.round(container.clientHeight * 0.55));
      observer = new IntersectionObserver(
        (entries) => {
          const top = container.getBoundingClientRect().top;
          for (const entry of entries) {
            const id = (entry.target as HTMLElement).dataset.navMessage;
            if (!id) continue;
            if (entry.isIntersecting) {
              inBand.add(id);
              above.delete(id);
            } else {
              inBand.delete(id);
              if (entry.boundingClientRect.top < top) above.add(id);
              else above.delete(id);
            }
          }
          publish();
        },
        { root: container, rootMargin: `0px 0px -${band}px 0px`, threshold: 0 },
      );
      container
        .querySelectorAll<HTMLElement>("[data-nav-message]")
        .forEach((node) => observer?.observe(node));
    };

    watch();
    // Mudança de altura (janela, painel dividido) refaz a faixa.
    const resize = new ResizeObserver(() => watch());
    resize.observe(container);
    return () => {
      observer?.disconnect();
      resize.disconnect();
    };
  }, [scrollRef, userMessages]);

  const scrollTo = (id: string) => {
    const container = scrollRef.current;
    if (!container) return;
    const node = Array.from(
      container.querySelectorAll<HTMLElement>("[data-nav-message]"),
    ).find((element) => element.dataset.navMessage === id);
    if (!node) return;
    const offset =
      node.getBoundingClientRect().top -
      container.getBoundingClientRect().top +
      container.scrollTop -
      20;
    container.scrollTo({
      top: Math.max(0, offset),
      behavior: reduce ? "auto" : "smooth",
    });
    setActiveId(id);
    setOpenGroup(null);
  };

  if (userMessages.length === 0) return null;

  return (
    <nav
      aria-label="Navegação das mensagens"
      onPointerLeave={() => {
        setHover(null);
        setOpenGroup(null);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") setOpenGroup(null);
      }}
      onWheel={(event) => {
        // A roda sobre os marcadores continua rolando a conversa.
        scrollRef.current?.scrollBy({ top: event.deltaY });
      }}
      style={{ width: NAV_WIDTH }}
      className="relative flex shrink-0 flex-col items-end justify-center py-8 pr-2.5"
    >
      {markers.map((marker, index) => {
        const stair = stairFor(index, hover);
        const hovered = hover === index;

        if (marker.kind === "message") {
          const active = marker.id === activeId;
          return (
            <div
              key={marker.id}
              style={{ height: SLOT }}
              onPointerEnter={() => setHover(index)}
              className="relative flex w-full items-center justify-end"
            >
              <button
                type="button"
                onClick={() => scrollTo(marker.id)}
                onFocus={() => setHover(index)}
                onBlur={() => setHover(null)}
                aria-label={`Ir para a mensagem: ${marker.preview}`}
                aria-current={active ? "true" : undefined}
                className="group/marker flex h-full w-full items-center justify-end"
              >
                <motion.span
                  animate={{
                    width: DASH + stair.growth + (active ? 4 : 0),
                    x: stair.x,
                  }}
                  transition={{
                    duration: 0.2,
                    ease: EASE,
                    delay: reduce ? 0 : stair.delay,
                  }}
                  className={`h-[3px] rounded-full transition-colors duration-150 ${
                    hovered
                      ? "bg-accent"
                      : active
                        ? "bg-accent/70"
                        : "bg-mist-500/45 group-hover/marker:bg-mist-300"
                  }`}
                />
              </button>

              <AnimatePresence>
                {hovered ? (
                  <motion.span
                    initial={{ opacity: 0, x: 4 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 4 }}
                    transition={quick}
                    className="pointer-events-none absolute right-full top-1/2 z-20 mr-2 w-[240px] -translate-y-1/2 rounded-[10px] border border-white/[0.08] bg-ink-850 px-2.5 py-2 text-left shadow-pop"
                  >
                    <span className="line-clamp-3 break-words text-[11px] leading-4 text-mist-200">
                      {marker.preview}
                    </span>
                  </motion.span>
                ) : null}
              </AnimatePresence>
            </div>
          );
        }

        const groupActive = marker.items.some((item) => item.id === activeId);
        const open = openGroup === marker.key;
        const latest = marker.items[marker.items.length - 1];
        return (
          <div
            key={marker.key}
            style={{ height: SLOT + 4 }}
            onPointerEnter={() => setHover(index)}
            className="relative flex w-full items-center justify-end"
          >
            <button
              type="button"
              onClick={() =>
                setOpenGroup((current) => (current === marker.key ? null : marker.key))
              }
              onFocus={() => setHover(index)}
              onBlur={() => setHover(null)}
              aria-label={`${marker.count} mensagens anteriores`}
              aria-haspopup="menu"
              aria-expanded={open}
              aria-current={groupActive ? "true" : undefined}
              title={`${marker.count} mensagens anteriores`}
              className="group/group flex h-full w-full items-center justify-end"
            >
              <motion.span
                animate={{ x: stair.x }}
                transition={{
                  duration: 0.2,
                  ease: EASE,
                  delay: reduce ? 0 : stair.delay,
                }}
                className="flex flex-col items-end gap-[2px]"
              >
                {[13, 9].map((width, bar) => (
                  <motion.span
                    key={bar}
                    animate={{
                      width: width + Math.max(0, stair.growth - bar * 2),
                    }}
                    transition={{
                      duration: 0.2,
                      ease: EASE,
                      delay: reduce ? 0 : stair.delay + bar * 0.01,
                    }}
                    className={`h-[2px] rounded-full transition-colors duration-150 ${
                      hovered || groupActive
                        ? "bg-accent"
                        : "bg-mist-500/45 group-hover/group:bg-mist-300"
                    }`}
                  />
                ))}
              </motion.span>
            </button>

            <AnimatePresence>
              {hovered && !open ? (
                <motion.span
                  initial={{ opacity: 0, x: 4 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 4 }}
                  transition={quick}
                  className="pointer-events-none absolute right-full top-1/2 z-20 mr-2 w-[240px] -translate-y-1/2 rounded-[10px] border border-white/[0.08] bg-ink-850 px-2.5 py-2 text-left shadow-pop"
                >
                  <span className="block text-[9.5px] font-semibold uppercase tracking-[0.12em] text-mist-500">
                    {marker.count} mensagens
                  </span>
                  <span className="mt-1 line-clamp-3 block break-words text-[11px] leading-4 text-mist-200">
                    {latest?.preview}
                  </span>
                </motion.span>
              ) : null}
            </AnimatePresence>

            <AnimatePresence>
              {open ? (
                <motion.div
                  role="menu"
                  initial={{ opacity: 0, x: 6 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 6 }}
                  transition={quick}
                  className="absolute right-full top-1/2 z-30 mr-2 max-h-[300px] w-[248px] -translate-y-1/2 overflow-y-auto rounded-[10px] border border-white/[0.08] bg-ink-850 p-1 shadow-pop"
                >
                  <p className="px-2 py-1 text-[9.5px] font-semibold uppercase tracking-[0.12em] text-mist-500">
                    {marker.count} mensagens
                  </p>
                  {marker.items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitem"
                      onClick={() => scrollTo(item.id)}
                      className="flex w-full items-start gap-2 rounded-[7px] px-2 py-1.5 text-left transition-colors hover:bg-white/[0.06]"
                    >
                      <span className="mt-[6px] h-1 w-1 shrink-0 rounded-full bg-mist-500" />
                      <span className="line-clamp-2 min-w-0 flex-1 break-words text-[11px] leading-4 text-mist-300">
                        {item.preview}
                      </span>
                    </button>
                  ))}
                </motion.div>
              ) : null}
            </AnimatePresence>
          </div>
        );
      })}
    </nav>
  );
}
