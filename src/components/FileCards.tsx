import { motion } from "motion/react";
import {
  attachmentCards,
  fileName,
  fileTypeLabel,
  isPreviewable,
} from "../lib/files";
import { fadeUp, quick } from "../lib/motion";
import type { TurnFile } from "../types";
import { Icon } from "./icons";

/** Cor e ícone por tipo de arquivo, dentro da paleta do produto. */
function toneFor(file: TurnFile): { icon: "file" | "preview" | "code"; className: string } {
  const label = fileTypeLabel(file.rel);
  if (label.startsWith("Página")) {
    return { icon: "preview", className: "text-accent" };
  }
  if (label.startsWith("Imagem")) {
    return { icon: "preview", className: "text-accent/80" };
  }
  if (label.startsWith("Documento") && label.endsWith("PDF")) {
    return { icon: "file", className: "text-red-300/90" };
  }
  if (label.startsWith("Código") || label.startsWith("Dados")) {
    return { icon: "code", className: "text-mist-300" };
  }
  return { icon: "file", className: "text-mist-400" };
}

/**
 * Cartões dos arquivos que o turno gerou.
 *
 * O clique só faz sentido quando o Preview do MicaHub sabe renderizar o tipo
 * (HTML, PDF ou imagem); os demais continuam visíveis, mas informativos — não
 * abrimos nada fora do Preview.
 */
export function FileCards({
  files,
  onOpen,
}: {
  files: TurnFile[] | undefined;
  onOpen?: (file: TurnFile) => void;
}) {
  const { cards, hidden } = attachmentCards(files);
  if (cards.length === 0) return null;

  return (
    <motion.div variants={fadeUp} initial="hidden" animate="show" className="flex flex-col gap-1.5">
      <div className="flex flex-wrap gap-2">
        {cards.map((file) => {
          const previewable = isPreviewable(file.rel);
          const tone = toneFor(file);
          const name = fileName(file.rel);
          const body = (
            <>
              <span
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] border border-white/[0.06] bg-white/[0.04] ${tone.className}`}
              >
                <Icon name={tone.icon} size={14} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px] font-medium leading-4 text-mist-100">
                  {name}
                </span>
                <span className="block truncate text-[10.5px] leading-4 text-mist-500">
                  {fileTypeLabel(file.rel)}
                </span>
              </span>
              {previewable ? (
                <Icon
                  name="preview"
                  size={11}
                  className="shrink-0 text-mist-500 opacity-0 transition-opacity group-hover/card:opacity-100"
                />
              ) : null}
            </>
          );

          const base =
            "group/card flex w-[210px] max-w-full items-center gap-2.5 rounded-[10px] border px-2.5 py-2 text-left transition-colors";
          if (!previewable || !onOpen) {
            return (
              <div
                key={file.rel}
                title={
                  previewable
                    ? file.rel
                    : `${file.rel} · não visualizável no Preview`
                }
                className={`${base} border-white/[0.05] bg-ink-900/40`}
              >
                {body}
              </div>
            );
          }
          return (
            <motion.button
              key={file.rel}
              type="button"
              whileHover={{ y: -1 }}
              transition={quick}
              onClick={() => onOpen(file)}
              title={`Abrir ${file.rel} no Preview`}
              className={`${base} border-white/[0.07] bg-ink-900/60 hover:border-white/[0.15] hover:bg-ink-850`}
            >
              {body}
            </motion.button>
          );
        })}
        {hidden > 0 ? (
          <span className="flex items-center px-1 text-[10.5px] text-mist-500">
            +{hidden} {hidden === 1 ? "arquivo" : "arquivos"}
          </span>
        ) : null}
      </div>
    </motion.div>
  );
}
