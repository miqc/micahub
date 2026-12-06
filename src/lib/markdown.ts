/**
 * Utilitários puros da renderização de Markdown (sem React).
 *
 * Duas responsabilidades:
 * - suavizar o Markdown incompleto que chega durante o streaming;
 * - achar a fronteira entre o prefixo já concluído (memoizável) e a cauda viva.
 */
import type { Element, Root } from "hast";
import { visit } from "unist-util-visit";

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const HEADING = /^\s{0,3}#{1,6}\s/;
const HR = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const LIST = /^\s{0,3}(?:[-*+]|\d{1,9}[.)])\s/;
const QUOTE = /^\s{0,3}>/;
const TABLE = /^\s{0,3}\|/;
const MATH = /^\s*\$\$/;
const INDENTED = /^(?:\t| {4})/;
const HTML_BLOCK = /^\s{0,3}</;
const REF_DEF = /^\s{0,3}\[[^\]]+\]:/;

/** Remove a quebra de linha final que toda cerca de código acrescenta. */
export function stripTrailingNewline(value: string): string {
  if (value.endsWith("\r\n")) return value.slice(0, -2);
  if (value.endsWith("\n")) return value.slice(0, -1);
  return value;
}

/** `language-ts` / `ts title=x` → `ts`. */
export function normalizeCodeLanguage(raw?: string | null): string {
  const value = (raw ?? "").trim().toLowerCase();
  if (!value) return "";
  const token = value.split(/[\s,{}]+/)[0] ?? "";
  return token.replace(/^language-/, "");
}

function fenceMarker(line: string): string | null {
  const match = FENCE.exec(line);
  return match ? match[1][0] : null;
}

/**
 * Substitui por espaços tudo que está dentro de cercas ou code spans,
 * preservando o comprimento — assim índices do texto mascarado valem no
 * original. Delimitadores dentro de código não são sintaxe.
 */
function maskCode(source: string): string {
  const lines = source.split("\n");
  let fence: string | null = null;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const marker = fenceMarker(line);
    if (marker && (fence === null || marker === fence)) {
      fence = fence === null ? marker : null;
      lines[index] = " ".repeat(line.length);
      continue;
    }
    if (fence !== null) {
      lines[index] = " ".repeat(line.length);
      continue;
    }
    lines[index] = maskInlineCode(line);
  }
  return lines.join("\n");
}

function maskInlineCode(line: string): string {
  if (!line.includes("`")) return line;
  const chars = line.split("");
  let index = 0;
  while (index < line.length) {
    if (line[index] !== "`") {
      index++;
      continue;
    }
    let run = 1;
    while (line[index + run] === "`") run++;
    const close = line.indexOf("`".repeat(run), index + run);
    if (close === -1) {
      index += run;
      continue;
    }
    for (let cursor = index; cursor < close + run; cursor++) chars[cursor] = " ";
    index = close + run;
  }
  return chars.join("");
}

function countOccurrences(value: string, marker: string): number {
  let count = 0;
  let from = 0;
  let index = -1;
  while ((index = value.indexOf(marker, from)) !== -1) {
    count++;
    from = index + marker.length;
  }
  return count;
}

/**
 * Um bloco `$$` aberto sem fechamento vira matemática até o fim do documento e
 * o KaTeX exibe erro. Durante o streaming, esconde o bloco em construção.
 */
export function trimUnclosedDisplayMath(source: string): string {
  if (!source.includes("$$")) return source;
  let fence: string | null = null;
  let offset = 0;
  let openAt = -1;

  while (offset <= source.length) {
    const newline = source.indexOf("\n", offset);
    const end = newline === -1 ? source.length : newline;
    const line = source.slice(offset, end);
    const marker = fenceMarker(line);

    if (marker) {
      if (fence === null) fence = marker;
      else if (marker === fence) fence = null;
    } else if (fence === null) {
      const trimmed = line.trimStart();
      if (trimmed.startsWith("$$")) {
        // `$$x$$` na mesma linha já abre e fecha; só a abertura sozinha fica
        // pendente até uma linha de fechamento.
        if (openAt === -1) {
          if (!trimmed.slice(2).includes("$$")) openAt = offset;
        } else {
          openAt = -1;
        }
      }
    }

    if (newline === -1) break;
    offset = newline + 1;
  }

  return openAt === -1 ? source : source.slice(0, openAt);
}

/** Início da última cerca ainda aberta, ou -1 quando todas fecharam. */
function openFenceStart(source: string): number {
  let open = -1;
  let marker: string | null = null;
  let offset = 0;

  while (offset <= source.length) {
    const newline = source.indexOf("\n", offset);
    const end = newline === -1 ? source.length : newline;
    const found = fenceMarker(source.slice(offset, end));

    if (found) {
      if (marker === null) {
        marker = found;
        open = offset;
      } else if (found === marker) {
        marker = null;
        open = -1;
      }
    }

    if (newline === -1) break;
    offset = newline + 1;
  }

  return open;
}

/**
 * Suaviza a cauda em streaming: remove o delimitador sem par mais recente de
 * `**`, `__` e `~~` (fora de código), para que `**negrito` apareça já
 * formatado em vez de mostrar o marcador literal até o fechamento chegar.
 *
 * Só o texto exibido é afetado; o conteúdo original (copiar, histórico) fica
 * intacto. `*`/`_` isolados não são tocados: são ambíguos demais.
 */
export function softenStreamingMarkdown(source: string): string {
  const markers = /[*_~]/.test(source);
  if (!markers && !source.includes("$$")) return source;
  const value = trimUnclosedDisplayMath(source);
  if (!markers) return value;

  // Cerca aberta é literal até fechar: nada a suavizar dentro dela, e o texto
  // antes dela costuma ser curto — o custo não acompanha o tamanho do código.
  const fence = openFenceStart(value);
  if (fence !== -1) return softenHead(value.slice(0, fence)) + value.slice(fence);
  return softenHead(value);
}

function softenHead(source: string): string {
  const masked = source.includes("`") ? maskCode(source) : source;
  let value = source;

  for (const marker of ["**", "__", "~~"]) {
    if (countOccurrences(masked, marker) % 2 === 0) continue;
    const at = masked.lastIndexOf(marker);
    if (at !== -1) value = value.slice(0, at) + value.slice(at + marker.length);
  }

  return value;
}

type BlockKind = "fence" | "heading" | "paragraph" | "hr" | "unsafe";

function blockKind(line: string): BlockKind {
  if (FENCE.test(line)) return "fence";
  if (HEADING.test(line)) return "heading";
  if (HR.test(line)) return "hr";
  if (
    MATH.test(line) ||
    QUOTE.test(line) ||
    LIST.test(line) ||
    TABLE.test(line) ||
    INDENTED.test(line) ||
    HTML_BLOCK.test(line) ||
    REF_DEF.test(line)
  ) {
    return "unsafe";
  }
  return "paragraph";
}

/**
 * Fronteira entre o Markdown já concluído e a cauda ainda em construção.
 *
 * Só corta em linha em branco fora de cerca e só quando os blocos dos dois
 * lados são auto-contidos (título, parágrafo, cerca fechada, régua). Listas,
 * tabelas, citações, blocos HTML e matemática ficam inteiros na cauda: nada é
 * dividido ao meio e o prefixo não é reparseado a cada token.
 *
 * `from` é a fronteira achada na chamada anterior (sempre o início de um
 * bloco, fora de cerca), então cada delta só varre o que chegou de novo.
 */
export function findStableBoundary(source: string, from = 0): number {
  let index = from;
  let fence: string | null = null;
  let blank = true;
  let blankStart = -1;
  let prevKind: BlockKind | null = null;
  let boundary = from;

  while (index < source.length) {
    let end = source.indexOf("\n", index);
    if (end === -1) end = source.length;
    const line = source.slice(index, end);
    const start = index;
    index = end + 1;

    const marker = fenceMarker(line);
    if (marker) {
      const opening = fence === null;
      if (opening) fence = marker;
      else if (marker === fence) fence = null;
      if (!opening && fence === null) prevKind = "fence";
      blank = false;
      blankStart = -1;
      continue;
    }
    if (fence !== null) {
      blank = false;
      blankStart = -1;
      continue;
    }

    if (line.trim() === "") {
      if (!blank) blankStart = start;
      blank = true;
      continue;
    }

    if (blank) {
      const kind = blockKind(line);
      if (
        prevKind !== null &&
        prevKind !== "unsafe" &&
        kind !== "unsafe"
      ) {
        boundary = blankStart === -1 ? start : blankStart;
      }
      prevKind = kind;
      blank = false;
      blankStart = -1;
    }
  }

  return boundary;
}

const SAFE_STYLE: Record<string, true> = {
  color: true,
  background: true,
  "background-color": true,
  "font-weight": true,
  "font-style": true,
  "text-decoration": true,
  "text-decoration-color": true,
  opacity: true,
};

/**
 * Sanitiza `style` inline vindo de HTML bruto: só propriedades tipográficas e
 * de cor, sem `url()`, `expression()` ou `@import`.
 */
export function sanitizeInlineStyle(value: string): string {
  return value
    .split(";")
    .map((declaration) => {
      const colon = declaration.indexOf(":");
      if (colon === -1) return "";
      const property = declaration.slice(0, colon).trim().toLowerCase();
      const content = declaration.slice(colon + 1).trim();
      if (!SAFE_STYLE[property] || !content) return "";
      if (/url\s*\(|expression\s*\(|@import|javascript:/i.test(content)) {
        return "";
      }
      return `${property}: ${content}`;
    })
    .filter(Boolean)
    .join("; ");
}

/** Plugin rehype: restringe o `style` de `span`/`div` ao conjunto seguro. */
export function rehypeRestrictStyles() {
  return (tree: Root) => {
    visit(tree, "element", (element: Element) => {
      if (element.tagName !== "span" && element.tagName !== "div") return;
      const style = element.properties.style;
      if (typeof style === "string") {
        element.properties.style = sanitizeInlineStyle(style);
      }
    });
  };
}
