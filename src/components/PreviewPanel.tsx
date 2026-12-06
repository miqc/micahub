import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { PreviewView } from "../hooks/usePreview";
import { DURATION, EASE, fadeIn, quick } from "../lib/motion";
import { basename } from "../lib/paths";
import type { PreviewState } from "../types";
import { Icon } from "./icons";

/** Largura inicial do painel e os limites do arrasto. */
export const PREVIEW_WIDTH = 440;
export const PREVIEW_MIN = 320;
export const PREVIEW_MAX = 900;
const DOCK_WIDTH = 40;

/** Largura do "celular" na visualização mobile. */
const MOBILE_WIDTH = 390;

function ToolButton({
  label,
  active,
  disabled,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors disabled:opacity-35 ${
        active
          ? "bg-white/[0.07] text-mist-100"
          : "text-mist-500 hover:bg-white/[0.05] hover:text-mist-200"
      }`}
    >
      {children}
    </button>
  );
}

function StatusDot({ status }: { status: PreviewState["status"] }) {
  const tone =
    status === "ready"
      ? "bg-accent"
      : status === "error"
        ? "bg-red-400/80"
        : "bg-mist-500/60";
  return <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${tone}`} aria-hidden />;
}

const STATUS_LABEL: Record<PreviewState["status"], string> = {
  ready: "sincronizado",
  empty: "vazio",
  error: "falhou",
};

/** Moldura de estado: mesma superfície para todos os casos fora do "ready". */
function StateBox({
  icon,
  title,
  detail,
  action,
}: {
  icon: "preview" | "spinner" | "warning" | "file";
  title: string;
  detail?: string | null;
  action?: React.ReactNode;
}) {
  return (
    <motion.div
      variants={fadeIn}
      initial="hidden"
      animate="show"
      className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center"
    >
      <span
        className={`flex h-9 w-9 items-center justify-center rounded-[10px] border border-white/[0.06] bg-ink-850 ${
          icon === "warning" ? "text-amber-300/90" : "text-mist-400"
        }`}
      >
        <Icon
          name={icon}
          size={16}
          className={icon === "spinner" ? "animate-spin-slow" : undefined}
        />
      </span>
      <p className="text-[12px] font-medium leading-5 text-mist-200">{title}</p>
      {detail ? (
        <p className="max-w-[300px] whitespace-pre-wrap break-words text-[10.5px] leading-4 text-mist-500">
          {detail}
        </p>
      ) : null}
      {action}
    </motion.div>
  );
}

function PrimaryButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mt-1 flex h-7 items-center gap-1.5 rounded-[7px] border border-white/[0.09] bg-ink-850 px-2.5 text-[11px] text-mist-200 transition-colors hover:border-white/[0.16] hover:bg-ink-800 hover:text-mist-100"
    >
      <Icon name="reload" size={11} />
      {label}
    </button>
  );
}

/** Conteúdo sincronizado: página, PDF ou imagem. */
function Content({
  state,
  token,
  mobile,
}: {
  state: PreviewState;
  token: number;
  mobile: boolean;
}) {
  const url = state.url;
  if (!url) return null;
  const key = `${url}-${token}`;

  const frame = (child: React.ReactNode, white = true) => (
    <div
      className={`h-full w-full overflow-hidden bg-ink-950 ${white ? "bg-white" : ""}`}
    >
      {child}
    </div>
  );

  const body =
    state.kind === "image" ? (
      <div className="flex h-full w-full items-center justify-center overflow-auto bg-ink-950 p-4">
        <img
          key={key}
          src={url}
          alt={state.entry ?? "Imagem do preview"}
          className="max-h-full max-w-full rounded-[6px] object-contain"
        />
      </div>
    ) : state.kind === "pdf" ? (
      <iframe
        key={key}
        src={url}
        title={state.entry ?? "Documento"}
        className="h-full w-full border-0 bg-ink-950"
      />
    ) : (
      frame(
        <iframe
          key={key}
          src={url}
          title={state.entry ?? "Preview"}
          // Origem própria + IPC só no frame principal do WebView: o conteúdo
          // visualizado não alcança a interface do MicaHub.
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
          className="h-full w-full border-0 bg-white"
        />,
      )
    );

  if (!mobile) return body;
  return (
    <div className="flex h-full justify-center overflow-auto bg-ink-950 px-4 py-4">
      <div
        className="h-full overflow-hidden rounded-[18px] border border-white/[0.08] bg-ink-900 shadow-pop"
        style={{ width: MOBILE_WIDTH, maxWidth: "100%" }}
      >
        {body}
      </div>
    </div>
  );
}

/**
 * Painel direito: Instant Preview do projeto.
 *
 * Ocupa o mesmo espaço que o painel de atividade ocupava — mesmo encaixe no
 * layout, mesma animação de largura, mesmo botão de recolher — com uma alça de
 * arrasto na borda esquerda. O iframe carrega o espelho sincronizado do
 * projeto pelo protocolo interno; nenhum servidor é iniciado.
 */
export function PreviewPanel({
  preview,
  open,
  width,
  onWidthChange,
  onToggle,
}: {
  /** Estado e controles do preview do projeto ativo (hook em `App`). */
  preview: PreviewView;
  open: boolean;
  width: number;
  onWidthChange: (width: number) => void;
  onToggle: () => void;
}) {
  const reduce = useReducedMotion();
  const { state } = preview;
  const [dragging, setDragging] = useState(false);
  const drag = useRef({ x: 0, width: PREVIEW_WIDTH });

  const title = state.entry ? basename(state.entry) : "Preview";
  const subtitle = state.entry ?? "Instant Preview";
  const ready = state.status === "ready" && Boolean(state.url);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, width };
    setDragging(true);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    // Arrastar para a esquerda alarga o painel.
    const next = drag.current.width + (drag.current.x - event.clientX);
    const limit = Math.max(PREVIEW_MIN, Math.round(window.innerWidth * 0.7));
    onWidthChange(Math.min(limit, Math.max(PREVIEW_MIN, next)));
  };

  return (
    <motion.div
      initial={false}
      animate={{ width: open ? width : DOCK_WIDTH }}
      transition={{ duration: dragging || reduce ? 0 : DURATION.slow, ease: EASE }}
      className="relative shrink-0 overflow-hidden border-l border-white/[0.05] bg-ink-900"
    >
      {open ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Redimensionar preview"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(event) => {
            event.currentTarget.releasePointerCapture(event.pointerId);
            setDragging(false);
          }}
          onPointerCancel={() => setDragging(false)}
          onDoubleClick={() => onWidthChange(PREVIEW_WIDTH)}
          className={`group absolute inset-y-0 left-0 z-20 w-[7px] cursor-col-resize ${
            dragging ? "bg-accent/15" : "hover:bg-white/[0.04]"
          }`}
        >
          <span
            className={`absolute inset-y-0 left-0 w-px ${
              dragging ? "bg-accent/70" : "bg-white/[0.08] group-hover:bg-white/[0.18]"
            }`}
          />
        </div>
      ) : null}

      <AnimatePresence initial={false} mode="wait">
        {open ? (
          <motion.aside
            key="preview"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { ...quick, delay: 0.04 } }}
            exit={{ opacity: 0, transition: quick }}
            style={{ width }}
            className="flex h-full flex-col"
          >
            <div className="flex h-11 shrink-0 items-center gap-2 border-b border-white/[0.04] px-3">
              <StatusDot status={state.status} />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate text-[11.5px] font-medium text-mist-100">
                    {title}
                  </span>
                  <span className="shrink-0 text-[10px] text-mist-500">
                    {STATUS_LABEL[state.status]}
                  </span>
                </span>
                <span
                  title={subtitle}
                  className="block truncate font-mono text-[10px] leading-3.5 text-mist-500"
                >
                  {subtitle}
                </span>
              </span>

              <div className="flex shrink-0 items-center gap-0.5">
                <ToolButton
                  label="Atualizar visualização"
                  onClick={preview.reload}
                  disabled={!ready}
                >
                  <Icon name="reload" size={12} />
                </ToolButton>
                <ToolButton
                  label="Abrir no aplicativo padrão"
                  onClick={() => void preview.openExternal()}
                  disabled={!ready}
                >
                  <Icon name="external" size={12} />
                </ToolButton>
                {state.kind === "html" ? (
                  <ToolButton
                    label={
                      preview.device === "desktop"
                        ? "Visualizar como celular"
                        : "Visualizar como desktop"
                    }
                    active={preview.device === "mobile"}
                    onClick={() =>
                      preview.setDevice((value) =>
                        value === "desktop" ? "mobile" : "desktop",
                      )
                    }
                  >
                    <Icon
                      name={preview.device === "desktop" ? "phone" : "monitor"}
                      size={12}
                    />
                  </ToolButton>
                ) : null}
                <ToolButton label="Recolher preview" onClick={onToggle}>
                  <Icon name="panel-close" size={13} />
                </ToolButton>
              </div>
            </div>

            <div className="relative min-h-0 flex-1 bg-ink-950">
              {state.status === "error" ? (
                <StateBox
                  icon="warning"
                  title="Não foi possível preparar o preview"
                  detail={state.error}
                  action={<PrimaryButton label="Tentar novamente" onClick={preview.reload} />}
                />
              ) : state.status === "empty" || !state.url ? (
                <StateBox
                  icon="preview"
                  title="Nenhum conteúdo visualizável"
                  detail={
                    state.error ??
                    "Peça à IA uma página, documento ou imagem: o resultado aparece aqui automaticamente."
                  }
                />
              ) : (
                <Content
                  state={state}
                  token={preview.reloadToken}
                  mobile={preview.device === "mobile" && state.kind === "html"}
                />
              )}
            </div>

            <div className="flex h-8 shrink-0 items-center gap-2 border-t border-white/[0.04] px-3 text-[10px] text-mist-500">
              {state.pages.length > 1 ? (
                <label className="flex min-w-0 flex-1 items-center gap-1.5">
                  <span className="sr-only">Página principal</span>
                  <select
                    value={state.entry ?? ""}
                    onChange={(event) => void preview.setEntry(event.target.value)}
                    className="min-w-0 flex-1 cursor-pointer truncate rounded bg-transparent py-0.5 pr-1 font-mono text-[10px] text-mist-400 outline-none transition-colors hover:text-mist-200 focus-visible:text-mist-100"
                  >
                    {state.pages.map((page) => (
                      <option key={page} value={page} className="bg-ink-900">
                        {page}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <span className="min-w-0 flex-1 truncate font-mono">{subtitle}</span>
              )}
              {ready ? (
                <span className="shrink-0 tabular-nums">
                  {state.files.length} {state.files.length === 1 ? "arquivo" : "arquivos"}
                </span>
              ) : null}
              {state.revision > 0 ? (
                <span className="shrink-0 tabular-nums">v{state.revision}</span>
              ) : null}
            </div>
          </motion.aside>
        ) : (
          <motion.button
            key="dock"
            type="button"
            onClick={onToggle}
            title="Abrir preview"
            aria-label="Abrir preview"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="flex h-full w-10 flex-col items-center gap-2 py-3 text-mist-500 transition-colors hover:bg-white/[0.03] hover:text-mist-200"
          >
            <Icon name="preview" size={14} />
            <StatusDot status={state.status} />
          </motion.button>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
