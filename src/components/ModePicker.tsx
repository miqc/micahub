import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { popIn, quick } from "../lib/motion";
import type { ModelEntry } from "../types";
import { Icon } from "./icons";

/** Nome curto de cada papel do OMP. */
const LABEL: Record<string, string> = {
  default: "Padrão",
  plan: "Plano",
  smol: "Rápido",
  slow: "Profundo",
  vision: "Visão",
  tiny: "Mínimo",
  memory: "Memória",
  judge: "Avaliação",
  advisor: "Conselho",
  image: "Imagem",
};

function roleLabel(role: string) {
  return LABEL[role] ?? role;
}

/** Modos oferecidos no composer. */
const ORDER = ["default", "plan"];

/**
 * Papel do agente (modo) em uso.
 *
 * Cada papel tem um modelo atribuído no OMP (`default`, `plan`, `smol`, `slow`,
 * `vision`, …). Escolher um papel aplica o modelo dele à sessão, com o nível de
 * raciocínio gravado nele — é o mesmo caminho do seletor de papéis do OMP.
 */
export function ModePicker({
  roles,
  catalog,
  currentModel,
  activeRole,
  disabled,
  onSelect,
}: {
  roles: Record<string, string>;
  catalog: ModelEntry[];
  /** Modelo em uso, no formato `provider::id` do composer. */
  currentModel: string | null;
  /** Papel escolhido pelo usuário (vence a inferência quando ainda bate). */
  activeRole: string | null;
  disabled?: boolean;
  onSelect: (role: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const names = ORDER;

  // O composer usa `provider::id`; os papéis usam `provider/id[:nível]`.
  const modelKey = currentModel?.replace("::", "/") ?? null;

  /** O papel aponta para o modelo em uso? */
  const matches = (role: string) => {
    const value = roles[role];
    if (!value || !modelKey) return false;
    return value === modelKey || value.startsWith(`${modelKey}:`);
  };

  // A escolha explícita manda; sem ela, vale o papel que aponta para o modelo.
  // Vários papéis podem apontar para o mesmo modelo (padrão e plano costumam
  // coincidir), por isso a inferência sozinha não é confiável.
  const active =
    (activeRole && matches(activeRole) ? activeRole : null) ??
    names.find(matches) ??
    (modelKey ? "default" : null);

  return (
    <div ref={rootRef} className="relative shrink-0">
      <motion.button
        type="button"
        onClick={() => setOpen((value) => !value)}
        disabled={disabled}
        aria-expanded={open}
        aria-label={`Modo: ${active ? roleLabel(active) : "não definido"}`}
        title="Papel do agente (modelo usado no modo)"
        whileHover={disabled ? undefined : { y: -1 }}
        whileTap={disabled ? undefined : { scale: 0.98 }}
        transition={quick}
        className={`flex h-7 items-center gap-1.5 rounded-[10px] px-2 text-2xs transition-colors disabled:cursor-default disabled:opacity-50 ${
          open
            ? "bg-white/[0.07] text-mist-100"
            : "text-mist-300 hover:bg-white/[0.05] hover:text-mist-100"
        }`}
      >
        <Icon name="layers" size={12} className="shrink-0 text-mist-400" />
        <span className="hidden xl:inline">
          {active ? roleLabel(active) : "Modo"}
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
            className="absolute bottom-full left-0 z-30 mb-2 w-[268px] overflow-hidden rounded-card border border-white/[0.09] bg-ink-850 shadow-pop"
          >
            <p className="px-2.5 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-mist-500">
              Modo do agente
            </p>
            <div className="p-1.5 pt-0">
              {names.map((role) => {
                const assignment = roles[role];
                const isActive = role === active;
                const available =
                  assignment &&
                  catalog.some(
                    (entry) =>
                      assignment === `${entry.provider}/${entry.id}` ||
                      assignment.startsWith(`${entry.provider}/${entry.id}:`),
                  );
                return (
                  <button
                    key={role}
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      if (!isActive && assignment) onSelect(role);
                    }}
                    disabled={!assignment || disabled}
                    title={assignment ?? "Papel sem modelo atribuído"}
                    className={`flex w-full items-start gap-2 rounded-[8px] px-2 py-1.5 text-left transition-colors disabled:cursor-default ${
                      isActive
                        ? "bg-white/[0.06]"
                        : "hover:bg-white/[0.04] disabled:hover:bg-transparent"
                    }`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span
                          className={`truncate text-[11.5px] ${
                            isActive ? "text-mist-100" : "text-mist-200"
                          }`}
                        >
                          {roleLabel(role)}
                        </span>
                        {!assignment ? (
                          <span className="shrink-0 rounded bg-white/[0.05] px-1 text-[9px] text-mist-500">
                            sem modelo
                          </span>
                        ) : !available ? (
                          <Icon
                            name="warning"
                            size={9}
                            className="shrink-0 text-amber-300/80"
                          />
                        ) : null}
                      </span>
                      <span className="mt-0.5 block truncate font-mono text-[9.5px] leading-3 text-mist-500">
                        {assignment ?? "atribua um modelo no seletor de modelos"}
                      </span>
                    </span>
                    {isActive ? (
                      <Icon
                        name="check"
                        size={11}
                        className="mt-0.5 shrink-0 text-accent"
                      />
                    ) : null}
                  </button>
                );
              })}
            </div>
            <p className="border-t border-white/[0.06] px-2.5 py-1.5 text-[10px] leading-3.5 text-mist-500">
              Cada modo usa o modelo atribuído ao papel no OMP.
            </p>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
