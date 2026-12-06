import type { TurnFile } from "../types";

/**
 * Tipo e formato de um arquivo do workspace, para o cartão de anexo.
 *
 * A classificação é só de apresentação: o Preview aceita exatamente os tipos
 * que o backend sabe servir (HTML, PDF e imagens), e é `isPreviewable` que
 * decide se o cartão abre o painel ou fica apenas informativo.
 */

export type FileKind =
  | "page"
  | "document"
  | "image"
  | "text"
  | "data"
  | "code"
  | "sheet"
  | "media"
  | "archive"
  | "other";

/** Extensões que o Preview do MicaHub renderiza (espelha `preview::kind_of`). */
const PREVIEWABLE = new Set([
  "html",
  "htm",
  "pdf",
  "svg",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "avif",
]);

const KIND: Record<string, FileKind> = {
  html: "page",
  htm: "page",
  pdf: "document",
  doc: "document",
  docx: "document",
  odt: "document",
  rtf: "document",
  svg: "image",
  png: "image",
  jpg: "image",
  jpeg: "image",
  webp: "image",
  gif: "image",
  avif: "image",
  bmp: "image",
  ico: "image",
  md: "text",
  txt: "text",
  log: "text",
  json: "data",
  xml: "data",
  yaml: "data",
  yml: "data",
  toml: "data",
  csv: "sheet",
  tsv: "sheet",
  xls: "sheet",
  xlsx: "sheet",
  js: "code",
  mjs: "code",
  cjs: "code",
  ts: "code",
  tsx: "code",
  jsx: "code",
  css: "code",
  scss: "code",
  rs: "code",
  py: "code",
  go: "code",
  java: "code",
  sh: "code",
  mp4: "media",
  webm: "media",
  mov: "media",
  mp3: "media",
  wav: "media",
  ogg: "media",
  zip: "archive",
  tar: "archive",
  gz: "archive",
  "7z": "archive",
  rar: "archive",
};

/** Nome do arquivo, aceitando separadores do Windows e de POSIX. */
export function fileName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** Extensão em minúsculas, sem o ponto (`""` quando não há). */
export function fileExtension(path: string): string {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

export function fileKind(path: string): FileKind {
  return KIND[fileExtension(path)] ?? "other";
}

const KIND_LABEL: Record<FileKind, string> = {
  page: "Página",
  document: "Documento",
  image: "Imagem",
  text: "Texto",
  data: "Dados",
  code: "Código",
  sheet: "Planilha",
  media: "Mídia",
  archive: "Arquivo",
  other: "Arquivo",
};

/** Nomes de formato que não são só a extensão em maiúsculas. */
const FORMAT: Record<string, string> = {
  md: "Markdown",
  htm: "HTML",
  jpeg: "JPEG",
  yml: "YAML",
  jpg: "JPG",
};

/**
 * Rótulo no formato do cartão: `Documento · PDF`.
 *
 * Sem extensão conhecida, o formato é a extensão crua; sem extensão nenhuma,
 * só a categoria.
 */
export function fileTypeLabel(path: string): string {
  const kind = fileKind(path);
  const ext = fileExtension(path);
  const format = ext ? (FORMAT[ext] ?? ext.toUpperCase()) : null;
  return format ? `${KIND_LABEL[kind]} · ${format}` : KIND_LABEL[kind];
}

/** O Preview do MicaHub consegue renderizar este arquivo? */
export function isPreviewable(path: string): boolean {
  return PREVIEWABLE.has(fileExtension(path));
}

/**
 * Arquivos que viram cartão: os criados no turno.
 *
 * Alterações já aparecem no resumo de mudanças (com diff); o cartão é para o
 * resultado novo. Repetidos são descartados e a lista é limitada — o resumo do
 * turno continua acessível no painel de atividades.
 */
export function attachmentCards(files: TurnFile[] | undefined, limit = 8): {
  cards: TurnFile[];
  hidden: number;
} {
  if (!files || files.length === 0) return { cards: [], hidden: 0 };
  const seen = new Set<string>();
  const created = files.filter((file) => {
    if (file.op !== "create") return false;
    const key = file.rel.replace(/\\/g, "/").toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { cards: created.slice(0, limit), hidden: Math.max(0, created.length - limit) };
}
