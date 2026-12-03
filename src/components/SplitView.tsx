import { motion } from "motion/react";
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { quick } from "../lib/motion";
import { Icon } from "./icons";

/** Largura da alça de redimensionamento, em pixels. */
export const SPLITTER_WIDTH = 7;

/**
 * Divisor arrastável entre dois painéis, como o de grupos de editores.
 *
 * O arrasto é relativo à área dos painéis: `onResize` recebe a fração
 * (0–1) reservada ao primeiro. Duplo clique volta ao meio.
 */
export function Splitter({
  containerRef,
  onResize,
  onReset,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  onResize: (ratio: number) => void;
  onReset: () => void;
}) {
  const [dragging, setDragging] = useState(false);

  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = containerRef.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    const ratio = (event.clientX - box.left) / box.width;
    // Fora dos extremos não há conversa legível: 20% é o mínimo útil.
    onResize(Math.min(0.8, Math.max(0.2, ratio)));
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Redimensionar painéis"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragging(true);
      }}
      onPointerMove={(event) => {
        if (dragging) move(event);
      }}
      onPointerUp={(event) => {
        event.currentTarget.releasePointerCapture(event.pointerId);
        setDragging(false);
      }}
      onPointerCancel={() => setDragging(false)}
      onDoubleClick={onReset}
      style={{ width: SPLITTER_WIDTH }}
      className={`group relative z-10 flex shrink-0 cursor-col-resize items-center justify-center bg-ink-950 transition-colors ${
        dragging ? "bg-accent/15" : "hover:bg-white/[0.04]"
      }`}
    >
      {/* Linha fina: aparece no hover, como nas bordas do VS Code. */}
      <motion.span
        animate={{ opacity: dragging ? 1 : 0.35 }}
        transition={quick}
        className={`h-full w-px ${
          dragging ? "bg-accent/70" : "bg-white/[0.08] group-hover:bg-white/[0.18]"
        }`}
      />
    </div>
  );
}

/**
 * Cabeçalho de painel com alça de arrasto.
 *
 * Arrastar um cabeçalho sobre o outro troca os painéis de lado — o mesmo gesto
 * de reorganizar grupos de editores. A sessão viva continua viva onde estiver:
 * muda só a posição.
 */
export function PaneHeader({
  title,
  subtitle,
  readOnly,
  active,
  onDragStart,
  onDrop,
  onDragEnd,
  actions,
}: {
  title: string;
  subtitle?: string | null;
  readOnly?: boolean;
  /** Painel com a sessão viva (recebe o composer). */
  active?: boolean;
  onDragStart?: () => void;
  onDrop?: () => void;
  onDragEnd?: () => void;
  actions?: React.ReactNode;
}) {
  const [over, setOver] = useState(false);
  const dropped = useRef(false);

  return (
    <div
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        // Firefox/WebView precisam de algum dado para iniciar o arrasto.
        event.dataTransfer.setData("text/plain", title);
        dropped.current = false;
        onDragStart?.();
      }}
      onDragEnd={() => onDragEnd?.()}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        if (!over) setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        if (dropped.current) return;
        dropped.current = true;
        onDrop?.();
      }}
      title="Arraste para trocar os painéis de lado"
      className={`flex h-9 shrink-0 cursor-grab items-center gap-2 border-b px-2.5 transition-colors active:cursor-grabbing ${
        over
          ? "border-accent/40 bg-accent/[0.07]"
          : active
            ? "border-white/[0.06] bg-ink-900/60"
            : "border-white/[0.05] bg-ink-900/30"
      }`}
    >
      <Icon
        name="layers"
        size={10}
        className="shrink-0 text-mist-500 opacity-60"
      />
      <span className="min-w-0 flex-1 truncate text-[11px] text-mist-200">
        {title}
      </span>
      {readOnly ? (
        <span className="shrink-0 rounded bg-white/[0.05] px-1 py-px text-[9px] uppercase tracking-wide text-mist-500">
          leitura
        </span>
      ) : null}
      {subtitle ? (
        <span className="hidden shrink-0 truncate text-[10px] text-mist-500 sm:inline">
          {subtitle}
        </span>
      ) : null}
      {actions}
    </div>
  );
}

/** Botão pequeno de ação do cabeçalho. */
export function PaneAction({
  label,
  icon,
  onClick,
  danger,
}: {
  label: string;
  icon: Parameters<typeof Icon>[0]["name"];
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded transition-colors hover:bg-white/[0.08] ${
        danger ? "text-mist-500 hover:text-red-300/80" : "text-mist-400 hover:text-mist-100"
      }`}
    >
      <Icon name={icon} size={11} />
    </button>
  );
}
