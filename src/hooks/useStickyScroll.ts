import { useCallback, useEffect, useRef, useState } from "react";
import { distanceToEnd, nextFollow, nextShowJump } from "../lib/scroll";

/**
 * Mantém a conversa colada no fim enquanto o agente escreve.
 *
 * Duas fontes de verdade:
 * - **Gesto do usuário** (`wheel`, toque, teclado e a própria rolagem): subir
 *   desliga o acompanhamento; voltar ao fim religa.
 * - **Um quadro por vez** (`requestAnimationFrame`): enquanto o turno está em
 *   andamento, o fim é reposto a cada quadro. Isso independe da ordem entre
 *   render, layout e evento de `scroll` — que é justamente onde a versão
 *   anterior perdia o acompanhamento.
 *
 * O `ResizeObserver` cobre o que muda de altura fora do streaming (imagem
 * decodificando, fonte carregando, bloco de ferramenta abrindo).
 */
export function useStickyScroll(
  scrollRef: React.RefObject<HTMLDivElement | null>,
  contentRef: React.RefObject<HTMLDivElement | null>,
  active: boolean,
) {
  const follow = useRef(true);
  /** Última posição conhecida, para distinguir gesto de reposição nossa. */
  const lastTop = useRef(0);
  const [showJump, setShowJump] = useState(false);
  const activeRef = useRef(active);
  activeRef.current = active;

  const pin = useCallback(() => {
    const node = scrollRef.current;
    if (!node) return;
    const max = node.scrollHeight - node.clientHeight;
    if (Math.abs(node.scrollTop - max) > 0.5) node.scrollTop = max;
    lastTop.current = node.scrollTop;
  }, [scrollRef]);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;

    lastTop.current = node.scrollTop;

    const onScroll = () => {
      const top = node.scrollTop;
      // Reposição nossa não é gesto: o topo só sobe quando o usuário rola.
      const movedUp = top < lastTop.current - 1;
      lastTop.current = top;
      const distance = distanceToEnd(node);
      follow.current = nextFollow(follow.current, { movedUp, distance });
      setShowJump((current) => nextShowJump(current, distance));
    };

    // Intenção antes da rolagem: um giro para cima já desliga o acompanhamento,
    // mesmo que o evento de `scroll` chegue no quadro seguinte.
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) follow.current = false;
    };

    let touchY: number | null = null;
    const onTouchStart = (event: TouchEvent) => {
      touchY = event.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY;
      if (y === undefined || touchY === null) return;
      // Dedo desce (y cresce) = conteúdo sobe = usuário foi para trás.
      if (y > touchY + 4) follow.current = false;
      touchY = y;
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (["PageUp", "ArrowUp", "Home"].includes(event.key)) {
        follow.current = false;
      }
    };

    node.addEventListener("scroll", onScroll, { passive: true });
    node.addEventListener("wheel", onWheel, { passive: true });
    node.addEventListener("touchstart", onTouchStart, { passive: true });
    node.addEventListener("touchmove", onTouchMove, { passive: true });
    node.addEventListener("keydown", onKeyDown);
    return () => {
      node.removeEventListener("scroll", onScroll);
      node.removeEventListener("wheel", onWheel);
      node.removeEventListener("touchstart", onTouchStart);
      node.removeEventListener("touchmove", onTouchMove);
      node.removeEventListener("keydown", onKeyDown);
    };
  }, [scrollRef]);

  // Um quadro por vez enquanto o turno corre: o fim é reposto sempre, sem
  // depender de qual efeito disparou primeiro.
  useEffect(() => {
    if (!active) return;
    let frame = 0;
    const tick = () => {
      if (follow.current) pin();
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [active, pin]);

  // Altura fora do streaming: imagem, fonte, bloco abrindo — e o próprio
  // contêiner, que encolhe quando o campo de digitação cresce.
  useEffect(() => {
    const node = scrollRef.current;
    const content = contentRef.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      if (follow.current) pin();
    });
    observer.observe(node);
    if (content) observer.observe(content);
    return () => observer.disconnect();
  }, [scrollRef, contentRef, pin]);

  /** Volta ao fim e volta a acompanhar a geração. */
  const jumpToEnd = useCallback(() => {
    follow.current = true;
    const node = scrollRef.current;
    if (!node) return;
    if (activeRef.current) {
      // Durante o turno o quadro seguinte mantém o fim: rolagem animada
      // brigaria com a reposição.
      pin();
      return;
    }
    const reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    node.scrollTo({
      top: node.scrollHeight,
      behavior: reduceMotion ? "auto" : "smooth",
    });
    lastTop.current = node.scrollTop;
  }, [pin, scrollRef]);

  /** Chamado ao trocar de conversa: a nova começa no fim, acompanhando. */
  const reset = useCallback(() => {
    follow.current = true;
    lastTop.current = 0;
    setShowJump(false);
  }, []);

  return { showJump, jumpToEnd, reset, following: follow };
}
