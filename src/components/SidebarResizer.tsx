import { motion } from "motion/react";
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  clampSidebarWidth,
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
} from "../lib/sidebar";
import { quick } from "../lib/motion";

/** Largura da alça, em pixels. */
const HANDLE = 6;

/**
 * Alça de redimensionamento da barra lateral do histórico.
 *
 * Fica na borda direita da coluna, fora do fluxo do conteúdo: arrastar muda a
 * largura da lateral sem mexer na conversa. Duplo clique (ou Home com foco)
 * volta à largura padrão; as setas ajustam de 16 em 16 px para quem navega
 * pelo teclado.
 */
export function SidebarResizer({
  width,
  onChange,
}: {
  width: number;
  onChange: (width: number) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ x: number; width: number } | null>(null);

  const move = (clientX: number) => {
    const anchor = start.current;
    if (!anchor) return;
    onChange(
      clampSidebarWidth(anchor.width + (clientX - anchor.x), window.innerWidth),
    );
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Redimensionar histórico"
      aria-valuenow={width}
      aria-valuemin={SIDEBAR_MIN}
      aria-valuemax={SIDEBAR_MAX}
      tabIndex={0}
      title="Arraste para redimensionar · duplo clique restaura"
      onPointerDown={(event: ReactPointerEvent<HTMLDivElement>) => {
        // Só o botão principal arrasta; clique direito abre o menu do sistema.
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = { x: event.clientX, width };
        setDragging(true);
      }}
      onPointerMove={(event) => {
        if (dragging) move(event.clientX);
      }}
      onPointerUp={(event) => {
        event.currentTarget.releasePointerCapture(event.pointerId);
        start.current = null;
        setDragging(false);
      }}
      onPointerCancel={() => {
        start.current = null;
        setDragging(false);
      }}
      onDoubleClick={() => onChange(SIDEBAR_DEFAULT)}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 48 : 16;
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          onChange(clampSidebarWidth(width - step, window.innerWidth));
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          onChange(clampSidebarWidth(width + step, window.innerWidth));
        } else if (event.key === "Home") {
          event.preventDefault();
          onChange(SIDEBAR_DEFAULT);
        }
      }}
      style={{ width: HANDLE }}
      className={`group relative z-20 flex shrink-0 cursor-col-resize items-center justify-center transition-colors focus-visible:outline-none ${
        dragging ? "bg-accent/10" : "bg-ink-950 hover:bg-white/[0.04]"
      }`}
    >
      {/* Linha fina na borda: aparece no hover/foco, como as bordas do editor. */}
      <motion.span
        aria-hidden
        animate={{ opacity: dragging ? 1 : 0.4 }}
        transition={quick}
        className={`h-full w-px ${
          dragging
            ? "bg-accent/70"
            : "bg-white/[0.06] group-hover:bg-white/[0.2] group-focus-visible:bg-accent/60"
        }`}
      />
    </div>
  );
}
