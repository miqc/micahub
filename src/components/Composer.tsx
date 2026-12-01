import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { quick, swap } from "../lib/motion";
import type { ModelEntry, ModelInfo } from "../types";
import { Icon } from "./icons";
import { basename } from "../lib/paths";
import { ModelPicker } from "./ModelPicker";
import { ThinkingPicker } from "./ThinkingPicker";
import { ModePicker } from "./ModePicker";

const MAX_HEIGHT = 220;

/** Percentual de contexto usado, limitado à faixa 0–100 para a barra. */
function clampPercent(value: number | null | undefined) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return Math.min(100, value);
}

export function Composer({
  disabled,
  streaming,
  models,
  selectedModel,
  thinkingLevel,
  thinkingLevels,
  catalog,
  roles,
  directory,
  autoApprove,
  contextUsed,
  onSend,
  onAbort,
  onSelectModel,
  onSelectThinking,
  onSelectRole,
  activeRole,
  onAssignRole,
  onToggleAutoApprove,
}: {
  disabled: boolean;
  streaming: boolean;
  models: ModelInfo[];
  selectedModel: string;
  /** Nível de raciocínio efetivo do modelo atual. */
  thinkingLevel: string | null;
  /** Níveis aceitos pelo modelo atual (varia por modelo). */
  thinkingLevels: string[];
  /** Catálogo do OMP: papéis e nível por modelo. */
  catalog: ModelEntry[];
  /** Papel → modelo, como está na config do OMP. */
  roles: Record<string, string>;
  directory: string | null;
  autoApprove: boolean;
  contextUsed?: number | null;
  onSend: (text: string) => void;
  onAbort: () => void;
  onSelectModel: (provider: string, modelId: string) => void;
  onSelectThinking: (level: string) => void;
  onSelectRole: (role: string) => void;
  /** Papel do agente escolhido (default/plan). */
  activeRole: string | null;
  onAssignRole: (role: string, model: string) => void;
  onToggleAutoApprove: () => void;
}) {
  const [value, setValue] = useState("");
  const [focused, setFocused] = useState(false);
  const areaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    area.style.height = "auto";
    area.style.height = `${Math.min(area.scrollHeight, MAX_HEIGHT)}px`;
  }, [value]);

  const submit = () => {
    const trimmed = value.trim();
    if (!trimmed || disabled || streaming) return;
    onSend(trimmed);
    setValue("");
  };

  const used = clampPercent(contextUsed);
  const canSend = !disabled && !streaming && value.trim().length > 0;
  const typing = focused && value.trim().length > 0;

  return (
    <div className="shrink-0 px-6 pb-4">
      <div className="mx-auto w-full max-w-[780px]">
        {/* `layout`: quando o campo cresce ou é limpo, a altura acompanha em vez
            de saltar. Só a caixa externa anima; o texto não é reanimado. */}
        <motion.div
          layout
          transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
          animate={{
            borderColor: typing
              ? "rgba(110, 231, 160, 0.28)"
              : streaming
                ? "rgba(110, 231, 160, 0.22)"
                : "rgba(255, 255, 255, 0.08)",
            boxShadow: typing
              ? "0 0 0 3px rgba(110, 231, 160, 0.07), 0 12px 32px rgba(0, 0, 0, 0.35)"
              : "0 1px 0 rgba(255, 255, 255, 0.04) inset, 0 12px 32px rgba(0, 0, 0, 0.35)",
          }}
          className="rounded-composer border bg-ink-850"
        >
          <textarea
            ref={areaRef}
            value={value}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onChange={(event) => setValue(event.target.value)}
            rows={1}
            disabled={disabled}
            spellCheck={false}
            placeholder={
              disabled
                ? "Disponível apenas no aplicativo desktop."
                : streaming
                  ? "O agente está trabalhando…"
                  : "Pergunte, peça uma alteração ou descreva uma tarefa…"
            }
            className="block max-h-[220px] w-full resize-none bg-transparent px-4 pb-2.5 pt-3.5 text-[13.5px] leading-[1.6] text-mist-100 outline-none placeholder:text-mist-500 disabled:cursor-not-allowed"
          />

          <div className="flex items-center gap-1 border-t border-white/[0.05] px-2 py-1.5">
            <ModelPicker
              models={models}
              catalog={catalog}
              roles={roles}
              selected={selectedModel}
              disabled={disabled}
              onSelect={onSelectModel}
              onAssignRole={onAssignRole}
            />

            <ThinkingPicker
              level={thinkingLevel}
              levels={thinkingLevels}
              disabled={disabled}
              onSelect={onSelectThinking}
            />

            <ModePicker
              roles={roles}
              catalog={catalog}
              currentModel={selectedModel || null}
              activeRole={activeRole}
              disabled={disabled}
              onSelect={onSelectRole}
            />

            <button
              type="button"
              onClick={onToggleAutoApprove}
              title={
                autoApprove
                  ? "Aprovação automática ativa: o agente executa ferramentas sem pedir confirmação. Aplica-se ao iniciar ou reabrir o OMP."
                  : "Aprovação manual: o agente pede confirmação antes de executar ferramentas. Aplica-se ao iniciar ou reabrir o OMP."
              }
              aria-pressed={autoApprove}
              className={`flex h-7 shrink-0 items-center gap-1.5 rounded-[10px] px-2 text-2xs transition-colors ${
                autoApprove
                  ? "text-mist-300 hover:bg-white/[0.05] hover:text-mist-100"
                  : "bg-amber-400/10 text-amber-200/90 hover:bg-amber-400/15"
              }`}
            >
              <Icon name="bolt" size={12} className="shrink-0" />
              <span className="hidden sm:inline">
                {autoApprove ? "Automático" : "Manual"}
              </span>
            </button>

            {directory ? (
              <span
                title={directory}
                className="hidden h-7 shrink-0 items-center gap-1.5 rounded-[10px] px-2 text-2xs text-mist-400 transition-colors hover:bg-white/[0.04] hover:text-mist-200 xl:flex"
              >
                <Icon name="folder" size={12} className="shrink-0" />
                <span className="truncate">{basename(directory)}</span>
              </span>
            ) : null}

            {used !== null ? (
              <span
                title="Contexto usado nesta sessão"
                className="ml-1 hidden h-7 shrink-0 items-center gap-2 rounded-[10px] px-2 text-2xs text-mist-500 xl:flex"
              >
                <span className="h-1 w-10 overflow-hidden rounded-full bg-white/[0.08]">
                  <span
                    className={`block h-full rounded-full ${
                      used > 85 ? "bg-amber-400/80" : "bg-accent/70"
                    }`}
                    style={{ width: `${used}%` }}
                  />
                </span>
                {Math.round(used)}%
              </span>
            ) : null}

            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              <AnimatePresence initial={false} mode="popLayout">
                {streaming ? (
                  <motion.span
                    key="running"
                    layout
                    initial={{ opacity: 0, x: 6 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 6 }}
                    transition={quick}
                    className="mr-1 hidden items-center gap-1.5 text-2xs text-mist-400 sm:flex"
                  >
                    <Icon
                      name="spinner"
                      size={11}
                      className="animate-spin-slow text-accent"
                    />
                    Executando
                  </motion.span>
                ) : null}
              </AnimatePresence>

              {/* O mesmo espaço alterna entre enviar e parar: o botão troca
                  com um scale curto, sem o layout pular. */}
              <div className="relative h-8 w-8">
                <AnimatePresence initial={false} mode="popLayout">
                  {streaming ? (
                    <motion.button
                      key="stop"
                      type="button"
                      onClick={onAbort}
                      title="Parar execução"
                      aria-label="Parar execução"
                      variants={swap}
                      initial="hidden"
                      animate="show"
                      exit="exit"
                      whileHover={{ scale: 1.04 }}
                      whileTap={{ scale: 0.95 }}
                      className="absolute inset-0 flex items-center justify-center rounded-[10px] border border-white/[0.09] bg-ink-850 text-mist-300 hover:border-red-400/40 hover:bg-red-400/[0.08] hover:text-red-300"
                    >
                      <Icon
                        name="stop"
                        size={11}
                        strokeWidth={1}
                        fill="currentColor"
                      />
                    </motion.button>
                  ) : (
                    <motion.button
                      key="send"
                      type="button"
                      onClick={submit}
                      disabled={!canSend}
                      title="Enviar (Enter)"
                      aria-label="Enviar"
                      variants={swap}
                      initial="hidden"
                      animate="show"
                      exit="exit"
                      whileHover={canSend ? { scale: 1.05 } : undefined}
                      whileTap={canSend ? { scale: 0.94 } : undefined}
                      className="absolute inset-0 flex items-center justify-center rounded-[10px] bg-accent text-[#08130C] hover:bg-accent-strong disabled:cursor-default disabled:bg-ink-700 disabled:text-mist-500"
                    >
                      <Icon name="arrow-up" size={14} strokeWidth={1.9} />
                    </motion.button>
                  )}
                </AnimatePresence>
              </div>
            </div>
          </div>
        </motion.div>
      </div>
    </div>
  );
}
