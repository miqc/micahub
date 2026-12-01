import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { popIn, quick } from "../lib/motion";
import { Icon } from "./icons";

/** Rótulo curto de cada nível; `auto` deixa o OMP decidir pelo modelo. */
const LABEL: Record<string, string> = {
  auto: "Automático",
  off: "Desligado",
  minimal: "Mínimo",
  low: "Baixo",
  medium: "Médio",
  high: "Alto",
  xhigh: "Muito alto",
  max: "Máximo",
};

function levelLabel(level: string) {
  return LABEL[level] ?? level;
}

const TRACK_WIDTH = 150;

/**
 * Controle de raciocínio do modelo atual.
 *
 * No composer fica só um botão compacto com a intensidade em miniatura; clicar
 * abre um pequeno painel com a trilha e a bolinha arrastável. A trilha é
 * dividida nos níveis que o OMP informa para aquele modelo (varia entre 5 e 8),
 * e o nível escolhido vale só para ele.
 */
export function ThinkingPicker({
  level,
  levels,
  disabled,
  onSelect,
}: {
  level: string | null;
  levels: string[];
  disabled?: boolean;
  onSelect: (level: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  // Enquanto arrasta, o índice é local: só ao soltar a bolinha o nível é
  // enviado ao OMP (um comando por gesto, não um por segmento).
  const [preview, setPreview] = useState<number | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const current = level ?? "auto";
  const steps = levels.filter((item) => item !== "auto");
  const activeIndex = Math.max(
    0,
    steps.indexOf(current) === -1 ? steps.length - 1 : steps.indexOf(current),
  );
  const shownIndex = preview ?? activeIndex;
  const ratio = steps.length <= 1 ? 1 : shownIndex / (steps.length - 1);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  /** Índice do nível sob o ponteiro (sem enviar nada). */
  const indexFromPointer = useCallback(
    (clientX: number) => {
      const track = trackRef.current;
      if (!track) return null;
      const box = track.getBoundingClientRect();
      const position = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
      return steps.length <= 1 ? 0 : Math.round(position * (steps.length - 1));
    },
    [steps],
  );

  const commit = useCallback(
    (index: number | null) => {
      if (index === null) return;
      const next = steps[index];
      if (next && next !== current) onSelect(next);
    },
    [current, onSelect, steps],
  );

  // Modelo sem raciocínio não expõe níveis: nada a configurar.
  if (levels.length === 0) return null;

  const label = levelLabel(current);

  return (
    <div ref={rootRef} className="relative shrink-0">
      <motion.button
        type="button"
        onClick={() => setOpen((value) => !value)}
        disabled={disabled}
        aria-expanded={open}
        aria-label={`Raciocínio: ${label}`}
        title={`Raciocínio: ${label}`}
        whileHover={disabled ? undefined : { y: -1 }}
        whileTap={disabled ? undefined : { scale: 0.98 }}
        transition={quick}
        className={`flex h-7 items-center gap-1.5 rounded-[10px] px-2 text-2xs transition-colors disabled:cursor-default disabled:opacity-50 ${
          open
            ? "bg-white/[0.07] text-mist-100"
            : "text-mist-300 hover:bg-white/[0.05] hover:text-mist-100"
        }`}
      >
        <Icon name="spark" size={12} className="shrink-0 text-accent/80" />
        <span className="hidden xl:inline">{label}</span>
        <span className="flex items-end gap-[2px] xl:hidden" aria-hidden="true">
          {steps.map((step, index) => (
            <span
              key={step}
              className={`w-[2px] rounded-full ${
                index <= activeIndex ? "bg-accent" : "bg-white/[0.18]"
              }`}
              style={{ height: `${4 + index * 1.2}px` }}
            />
          ))}
        </span>
        <motion.span
          animate={{ rotate: open ? 180 : 0 }}
          transition={quick}
          className="flex shrink-0 text-mist-500"
        >
          <Icon name="chevron-down" size={11} />
        </motion.span>
      </motion.button>

      <AnimatePresence>
        {open ? (
          <motion.div
            variants={popIn}
            initial="hidden"
            animate="show"
            exit="exit"
            style={{ transformOrigin: "bottom left" }}
            className="absolute bottom-full left-0 z-30 mb-2 w-[236px] rounded-card border border-white/[0.09] bg-ink-850 p-3 shadow-pop"
          >
            <div className="mb-2.5 flex items-baseline justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-mist-500">
                Raciocínio
              </span>
              <span className="truncate text-[11px] text-mist-200">{label}</span>
            </div>

            <div
              ref={trackRef}
              role="slider"
              tabIndex={disabled ? -1 : 0}
              aria-label="Nível de raciocínio"
              aria-valuemin={0}
              aria-valuemax={Math.max(0, steps.length - 1)}
              aria-valuenow={shownIndex}
              aria-valuetext={label}
              aria-disabled={disabled}
              onPointerDown={(event) => {
                if (disabled) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                setDragging(true);
                setPreview(indexFromPointer(event.clientX));
              }}
              onPointerMove={(event) => {
                if (dragging) setPreview(indexFromPointer(event.clientX));
              }}
              onPointerUp={(event) => {
                if (!dragging) return;
                event.currentTarget.releasePointerCapture(event.pointerId);
                setDragging(false);
                commit(indexFromPointer(event.clientX));
                setPreview(null);
              }}
              onPointerCancel={() => {
                setDragging(false);
                setPreview(null);
              }}
              className={`relative flex h-5 touch-none select-none items-center ${
                disabled ? "cursor-default opacity-50" : "cursor-pointer"
              }`}
              style={{ width: TRACK_WIDTH }}
            >
              <span className="absolute inset-x-0 h-[3px] rounded-full bg-white/[0.12]" />
              <span
                className="absolute left-0 h-[3px] rounded-full bg-accent/80"
                style={{
                  width: `${ratio * 100}%`,
                  transition: dragging ? undefined : "width 150ms ease-out",
                }}
              />

              <span className="absolute inset-x-0 flex items-center justify-between">
                {steps.map((step, index) => (
                  <span
                    key={step}
                    className={`h-[3px] w-[3px] rounded-full ${
                      index <= shownIndex ? "bg-accent" : "bg-white/[0.22]"
                    }`}
                  />
                ))}
              </span>

              {/* Bolinha arrastável. */}
              <span
                className={`absolute top-1/2 flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded-full border bg-ink-850 shadow-[0_1px_4px_rgba(0,0,0,0.55)] ${
                  dragging ? "border-accent" : "border-white/[0.3]"
                }`}
                style={{
                  left: `calc(${ratio * 100}% - 8px)`,
                  transition: dragging
                    ? "border-color 120ms"
                    : "left 150ms ease-out, border-color 120ms",
                }}
              >
                <span
                  className={`h-1 w-1 rounded-full ${
                    dragging ? "bg-accent" : "bg-white/[0.45]"
                  }`}
                />
              </span>
            </div>

            <div className="mt-2 flex items-center justify-between text-[10px] text-mist-500">
              <span>{levelLabel(steps[0] ?? "off")}</span>
              <span>{levelLabel(steps[steps.length - 1] ?? "max")}</span>
            </div>

            {levels.includes("auto") ? (
              <button
                type="button"
                onClick={() => {
                  if (!disabled && current !== "auto") onSelect("auto");
                }}
                aria-pressed={current === "auto"}
                className={`mt-2.5 flex w-full items-center justify-between rounded-[8px] px-2 py-1.5 text-[11px] transition-colors ${
                  current === "auto"
                    ? "bg-accent/[0.08] text-accent/90"
                    : "text-mist-300 hover:bg-white/[0.05] hover:text-mist-100"
                }`}
              >
                Automático
                {current === "auto" ? (
                  <Icon name="check" size={11} />
                ) : (
                  <span className="text-[10px] text-mist-500">
                    o modelo decide
                  </span>
                )}
              </button>
            ) : null}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
