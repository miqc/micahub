import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { inTauri } from "../hooks/useOmpSession";
import { quick, swap } from "../lib/motion";
import type {
  ImageAttachment,
  ModelDaily,
  ModelEntry,
  ModelInfo,
} from "../types";
import { Icon } from "./icons";
import { formatCost } from "../lib/usage";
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
  contextUsed,
  dailyCost,
  onSend,
  onAbort,
  onSelectModel,
  onSelectThinking,
  onSelectRole,
  activeRole,
  onAssignRole,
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
  contextUsed?: number | null;
  /** Custo de hoje do modelo selecionado, quando a conta permite saber. */
  dailyCost?: ModelDaily | null;
  onSend: (text: string, images: ImageAttachment[]) => void;
  onAbort: () => void;
  onSelectModel: (provider: string, modelId: string) => void;
  onSelectThinking: (level: string) => void;
  onSelectRole: (role: string) => void;
  /** Papel do agente escolhido (default/plan). */
  activeRole: string | null;
  onAssignRole: (role: string, model: string) => void;
}) {
  const [value, setValue] = useState("");
  const [focused, setFocused] = useState(false);
  const [images, setImages] = useState<ImageAttachment[]>([]);
  const [attachError, setAttachError] = useState<string | null>(null);
  const areaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    area.style.height = "auto";
    area.style.height = `${Math.min(area.scrollHeight, MAX_HEIGHT)}px`;
  }, [value]);

  const submit = () => {
    const trimmed = value.trim();
    if ((!trimmed && images.length === 0) || disabled || streaming) return;
    onSend(trimmed, images);
    setValue("");
    setImages([]);
  };

  /** Abre o explorador nativo e anexa as imagens escolhidas. */
  const attach = async () => {
    if (!inTauri || disabled) return;
    setAttachError(null);
    try {
      const picked = await open({
        multiple: true,
        title: "Anexar imagens",
        filters: [
          { name: "Imagens", extensions: ["png", "jpg", "jpeg", "gif", "webp"] },
        ],
      });
      const paths = (Array.isArray(picked) ? picked : picked ? [picked] : []).filter(
        (item): item is string => typeof item === "string",
      );
      if (paths.length === 0) return;

      const loaded: ImageAttachment[] = [];
      for (const path of paths) {
        const file = await invoke<{ data: string; mimeType: string }>(
          "read_image",
          { path },
        );
        loaded.push({
          ...file,
          name: path.split(/[\\/]/).pop() ?? path,
        });
      }
      setImages((prev) => [...prev, ...loaded]);
    } catch (reason) {
      setAttachError(
        typeof reason === "string" ? reason : "Falha ao anexar a imagem.",
      );
    }
  };

  const used = clampPercent(contextUsed);
  const canSend =
    !disabled &&
    !streaming &&
    (value.trim().length > 0 || images.length > 0);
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
          <AnimatePresence initial={false}>
            {images.length > 0 ? (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                className="overflow-hidden"
              >
                <div className="flex flex-wrap gap-1.5 px-3 pt-2.5">
                  {images.map((image, index) => (
                    <span
                      key={`${image.name}-${index}`}
                      className="flex items-center gap-1.5 rounded-[8px] border border-white/[0.08] bg-ink-800 py-1 pl-1 pr-1.5"
                    >
                      <img
                        src={`data:${image.mimeType};base64,${image.data}`}
                        alt={image.name}
                        className="h-7 w-7 rounded-[5px] object-cover"
                      />
                      <span className="max-w-[140px] truncate text-[10.5px] text-mist-300">
                        {image.name}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setImages((prev) =>
                            prev.filter((_, item) => item !== index),
                          )
                        }
                        aria-label={`Remover ${image.name}`}
                        className="flex h-4 w-4 items-center justify-center rounded text-mist-500 transition-colors hover:bg-white/[0.08] hover:text-mist-100"
                      >
                        <Icon name="close" size={9} />
                      </button>
                    </span>
                  ))}
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>

          <textarea
            ref={areaRef}
            value={value}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={(event) => {
              // Enter envia; Shift+Enter quebra linha. `isComposing` protege
              // teclados de composição (acentos, japonês) de enviar no meio.
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                submit();
              }
            }}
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

          {/* Em painel estreito (modo dividido) os seletores quebram linha em
              vez de empurrar a largura da conversa. */}
          <div className="flex min-w-0 flex-wrap items-center gap-1 border-t border-white/[0.05] px-2 py-1.5">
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

            {dailyCost ? (
              <span
                title={`Hoje com ${dailyCost.label}: ${formatCost(
                  dailyCost.cost,
                )} em ${dailyCost.requests} ${
                  dailyCost.requests === 1 ? "requisição" : "requisições"
                }. Todos os modelos hoje: ${formatCost(dailyCost.dayCost)}.`}
                className="hidden h-7 shrink-0 items-center gap-1.5 rounded-[10px] px-2 text-2xs text-mist-400 transition-colors hover:bg-white/[0.04] hover:text-mist-200 sm:flex"
              >
                <Icon name="usage" size={12} className="shrink-0 text-accent/70" />
                <span className="tabular-nums">
                  hoje {formatCost(dailyCost.cost)}
                </span>
              </span>
            ) : null}

            {used !== null ? (
              <span
                title="Contexto usado nesta sessão"
                className="ml-1 hidden h-7 shrink-0 items-center gap-2 rounded-[10px] px-2 text-2xs tabular-nums text-mist-500 lg:flex"
              >
                <span className="h-2 w-24 overflow-hidden rounded-full bg-white/[0.08]">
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

              {/* Anexo ao lado do envio, com a mesma forma do botão de enviar. */}
              <motion.button
                type="button"
                onClick={() => void attach()}
                disabled={disabled || streaming}
                aria-label="Anexar imagem"
                title="Anexar imagem"
                whileHover={disabled || streaming ? undefined : { scale: 1.05 }}
                whileTap={disabled || streaming ? undefined : { scale: 0.94 }}
                transition={quick}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] border border-white/[0.09] text-mist-300 transition-colors hover:border-white/[0.18] hover:bg-white/[0.05] hover:text-mist-100 disabled:cursor-default disabled:opacity-40"
              >
                <Icon name="plus" size={14} strokeWidth={2} />
              </motion.button>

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

        <AnimatePresence initial={false}>
          {attachError ? (
            <motion.p
              initial={{ opacity: 0, y: -2 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="mt-1.5 flex items-center gap-1.5 text-[10.5px] text-amber-300/90"
            >
              <Icon name="warning" size={10} className="shrink-0" />
              {attachError}
            </motion.p>
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}
