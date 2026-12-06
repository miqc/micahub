import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { popIn, quick } from "../lib/motion";
import { basename, samePath } from "../lib/paths";
import type { ProjectView } from "../hooks/useProjects";
import { Icon } from "./icons";

/**
 * Seletor de projetos.
 *
 * Mostra o projeto ativo com o caminho completo e, quando o diretório real do
 * processo diverge do projeto selecionado, avisa em vez de esconder: a
 * interface nunca deve sugerir que o agente está numa pasta onde não está.
 */
export function ProjectSwitcher({
  items,
  active,
  fallbackCwd,
  actualCwd,
  busy,
  disabled,
  onPick,
  onSwitch,
  onRemove,
  onAdopt,
  onUseDefault,
}: {
  items: ProjectView[];
  active: ProjectView | null;
  /** Diretório padrão do OMP, usado quando nenhum projeto foi escolhido. */
  fallbackCwd: string | null;
  actualCwd: string | null;
  busy: boolean;
  disabled: boolean;
  onPick: () => void;
  onSwitch: (id: string) => void;
  onRemove: (id: string) => void;
  onAdopt: () => void;
  /** Volta a rodar na pasta padrão do OMP (sem projeto ativo). */
  onUseDefault: () => void;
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

  const mismatch =
    active !== null && actualCwd !== null && !samePath(actualCwd, active.path);
  // Sem projeto escolhido o agente roda na pasta padrão do OMP — é isso que o
  // card precisa dizer, em vez de um "sem projeto" ambíguo.
  const title = active?.name ?? "Padrão do OMP";
  // Um projeto que sumiu do disco mostra o motivo no lugar do caminho.
  const subtitle =
    active?.problem ??
    active?.path ??
    fallbackCwd ??
    actualCwd ??
    "Nenhuma pasta selecionada";

  return (
    <div ref={rootRef} className="relative">
      <motion.button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label={`Projeto: ${title}`}
        title={subtitle}
        whileHover={{ y: -1 }}
        transition={quick}
        className={`flex w-full min-w-0 items-center gap-2 rounded-[9px] border px-2 py-1.5 text-left transition-colors ${
          mismatch || (active && !active.exists)
            ? "border-amber-400/25 bg-amber-400/[0.06] hover:border-amber-400/40"
            : "border-white/[0.06] bg-ink-850 hover:border-white/[0.12] hover:bg-ink-800"
        }`}
      >
        <span
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] ${
            active
              ? "bg-accent/10 text-accent"
              : "bg-white/[0.05] text-mist-400"
          }`}
        >
          <Icon name="folder" size={14} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1">
            <span className="truncate text-[12.5px] font-semibold leading-4 text-mist-100">
              {title}
            </span>
            {mismatch || (active && !active.exists) ? (
              <Icon
                name="warning"
                size={10}
                className="shrink-0 text-amber-300/90"
              />
            ) : null}
          </span>
          <span className="block truncate text-[10.5px] leading-4 text-mist-500">
            {subtitle}
          </span>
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
            style={{ transformOrigin: "top left" }}
            className="absolute left-0 right-0 top-full z-30 mt-1.5 overflow-hidden rounded-card border border-white/[0.09] bg-ink-850 shadow-pop"
          >
            {mismatch ? (
              <div className="flex flex-col gap-1.5 border-b border-amber-400/15 bg-amber-400/[0.06] px-2.5 py-2">
                <p className="text-[10.5px] leading-4 text-amber-200/90">
                  O agente está em{" "}
                  <span className="font-mono">{basename(actualCwd ?? "")}</span>,
                  não em <span className="font-mono">{active?.name}</span>.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onAdopt();
                  }}
                  disabled={disabled || busy}
                  className="self-start rounded-md border border-white/[0.12] px-2 py-0.5 text-[10.5px] text-mist-200 transition-colors hover:border-white/[0.2] hover:bg-white/[0.06] disabled:opacity-50"
                >
                  Usar {active?.name}
                </button>
              </div>
            ) : null}

            <div className="max-h-[220px] overflow-y-auto p-1.5">
              {/* O diretório padrão é sempre uma opção: escolhê-lo é voltar ao
                  comportamento do OMP sem projeto. */}
              <div className="mb-1 flex items-center gap-1 rounded-[8px] pr-1">
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    if (active) onUseDefault();
                  }}
                  disabled={busy || disabled || !active}
                  title={fallbackCwd ?? undefined}
                  className={`flex min-w-0 flex-1 items-center gap-2 rounded-[8px] px-2 py-1.5 text-left transition-colors disabled:cursor-default ${
                    active ? "hover:bg-white/[0.04]" : "bg-white/[0.05]"
                  }`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-[11.5px] text-mist-200">
                        Padrão do OMP
                      </span>
                      {!active ? (
                        <Icon
                          name="check"
                          size={11}
                          className="shrink-0 text-accent"
                        />
                      ) : null}
                    </span>
                    <span className="block truncate text-[10px] leading-3.5 text-mist-500">
                      {fallbackCwd ?? "Diretório padrão do ambiente"}
                    </span>
                  </span>
                </button>
              </div>

              {items.length === 0 ? (
                <p className="px-2 py-2 text-[11px] leading-4 text-mist-500">
                  Nenhum projeto cadastrado ainda.
                </p>
              ) : (
                items.map((item) => {
                  const isActive = item.id === active?.id;
                  return (
                    <div
                      key={item.id}
                      className={`group flex items-center gap-1 rounded-[8px] pr-1 transition-colors ${
                        isActive ? "bg-white/[0.06]" : "hover:bg-white/[0.04]"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false);
                          if (!isActive) onSwitch(item.id);
                        }}
                        disabled={busy || disabled || !item.exists}
                        title={item.problem ?? item.path}
                        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left disabled:cursor-default disabled:opacity-60"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span
                              className={`truncate text-[11.5px] ${
                                isActive ? "text-mist-100" : "text-mist-200"
                              }`}
                            >
                              {item.name}
                            </span>
                            {!item.exists ? (
                              <Icon
                                name="warning"
                                size={9}
                                className="shrink-0 text-amber-300/80"
                              />
                            ) : null}
                          </span>
                          <span className="block truncate text-[10px] leading-3.5 text-mist-500">
                            {item.problem ?? item.path}
                          </span>
                        </span>
                        {isActive ? (
                          <Icon
                            name="check"
                            size={11}
                            className="shrink-0 text-accent"
                          />
                        ) : null}
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemove(item.id)}
                        disabled={busy}
                        aria-label={`Remover ${item.name}`}
                        title="Remover dos projetos"
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-mist-500 opacity-0 transition-colors hover:bg-white/[0.08] hover:text-mist-100 group-hover:opacity-100 focus-visible:opacity-100 disabled:opacity-0"
                      >
                        <Icon name="close" size={10} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            <div className="border-t border-white/[0.06] p-1.5">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onPick();
                }}
                disabled={busy}
                className="flex w-full items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-[11.5px] text-mist-300 transition-colors hover:bg-white/[0.05] hover:text-mist-100 disabled:opacity-50"
              >
                <Icon name="plus" size={12} />
                Abrir pasta…
              </button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
