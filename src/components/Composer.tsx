import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { quick, swap } from "../lib/motion";
import { basename } from "../lib/paths";
import type { ImageAttachment, ModelDaily, ModelEntry, ModelInfo } from "../types";
import { Icon } from "./icons";
import { ModelPicker } from "./ModelPicker";
import { ThinkingPicker } from "./ThinkingPicker";
import { ModePicker } from "./ModePicker";

const MAX_HEIGHT = 220;
const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp"];

function errorText(error: unknown) {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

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
  status,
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
  /**
   * Linha de status do turno, desenhada dentro da mesma coluna do campo.
   * Fica aqui (e não no chamador) para o texto alinhar com o composer em
   * qualquer largura de janela.
   */
  status?: ReactNode;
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
  /** Custo de hoje do modelo em uso; `null` quando o provedor não informa. */
  dailyCost?: ModelDaily | null;
  /** Imagens anexadas à mensagem, no formato que o OMP aceita. */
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
  const [attaching, setAttaching] = useState(false);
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
    setAttachError(null);
  };

  /** Abre o seletor nativo e lê as imagens como base64, formato do OMP. */
  const pickImages = async () => {
    if (disabled || streaming || attaching) return;
    setAttachError(null);
    setAttaching(true);
    try {
      const picked = await open({
        multiple: true,
        directory: false,
        title: "Anexar imagem",
        filters: [{ name: "Imagens", extensions: IMAGE_EXTENSIONS }],
      });
      const paths = typeof picked === "string" ? [picked] : (picked ?? []);
      if (paths.length === 0) return;
      const loaded = await Promise.all(
        paths.map(async (path) => {
          const image = await invoke<{ data: string; mimeType: string }>(
            "read_image",
            { path },
          );
          return { ...image, name: basename(path) };
        }),
      );
      setImages((prev) => [...prev, ...loaded]);
    } catch (reason) {
      setAttachError(errorText(reason));
    } finally {
      setAttaching(false);
    }
  };

  const used = clampPercent(contextUsed);
  const canSend =
    !disabled && !streaming && (value.trim().length > 0 || images.length > 0);
  const typing = focused && value.trim().length > 0;

  return (
    <div className="shrink-0 px-6 pb-4">
      <div className="mx-auto w-full max-w-[780px]">
        {status}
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
                key="attachments"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.15, ease: [0.16, 1, 0.3, 1] }}
                className="overflow-hidden"
              >
                <div className="flex flex-wrap gap-2 px-3 pt-3">
                  {images.map((image, index) => (
                    <motion.div
                      key={`${image.name}-${index}`}
                      layout
                      initial={{ opacity: 0, scale: 0.94 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.94 }}
                      transition={quick}
                      className="group/attach relative h-14 w-14 shrink-0"
                    >
                      <img
                        src={`data:${image.mimeType};base64,${image.data}`}
                        alt={image.name}
                        title={image.name}
                        className="h-full w-full rounded-[8px] border border-white/[0.07] object-cover"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setImages((prev) =>
                            prev.filter((_, position) => position !== index),
                          )
                        }
                        title={`Remover ${image.name}`}
                        aria-label={`Remover ${image.name}`}
                        className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full border border-white/[0.12] bg-ink-800 text-mist-300 opacity-0 transition hover:bg-ink-700 hover:text-mist-100 focus-visible:opacity-100 group-hover/attach:opacity-100"
                      >
                        <Icon name="close" size={9} strokeWidth={2.2} />
                      </button>
                    </motion.div>
                  ))}
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>

          {attachError ? (
            <p role="alert" className="px-4 pt-2.5 text-2xs text-red-300">
              {attachError}
            </p>
          ) : null}

          <textarea
            ref={areaRef}
            value={value}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submit();
              }
            }}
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


            {used !== null ? (
              <span
                title="Contexto usado nesta sessão"
                className="ml-1 hidden h-7 shrink-0 items-center gap-2 rounded-[10px] px-2 text-[11px] text-mist-500 xl:flex"
              >
                <span className="h-1.5 w-16 overflow-hidden rounded-full bg-white/[0.08]">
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

            {dailyCost && dailyCost.cost > 0 ? (
              <span
                title={`Custo de hoje neste modelo (${dailyCost.requests} requisições)`}
                className="hidden h-7 shrink-0 items-center gap-1.5 rounded-[10px] px-2 text-2xs text-mist-500 xl:flex"
              >
                <Icon name="usage" size={12} className="shrink-0" />
                {dailyCost.cost.toLocaleString("pt-BR", {
                  style: "currency",
                  currency: "USD",
                })}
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

              <button
                type="button"
                onClick={() => void pickImages()}
                disabled={disabled || streaming || attaching}
                title="Anexar imagem"
                aria-label="Anexar imagem"
                className="flex h-8 w-8 items-center justify-center rounded-[10px] border border-white/[0.09] bg-ink-850 text-mist-400 transition hover:border-white/[0.16] hover:bg-ink-800 hover:text-mist-200 disabled:cursor-default disabled:opacity-40"
              >
                {attaching ? (
                  <Icon name="spinner" size={13} className="animate-spin-slow" />
                ) : (
                  <Icon name="attach" size={14} strokeWidth={1.8} />
                )}
              </button>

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
