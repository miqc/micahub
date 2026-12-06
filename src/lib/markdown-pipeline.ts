import type { Element, Root } from "hast";
import { defaultSchema } from "rehype-sanitize";
import type { Schema } from "hast-util-sanitize";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type { PluggableList } from "unified";
import { visit } from "unist-util-visit";
import { expandLatexColors } from "./latex-colors.ts";
import { rehypeRestrictStyles } from "./markdown.ts";

/**
 * Pipeline de Markdown do chat.
 *
 * Ordem importa: o HTML bruto é interpretado (`rehypeRaw`) e imediatamente
 * sanitizado — antes de qualquer outro plugin, para que nada gerado a partir
 * dele escape da lista branca. O KaTeX roda depois: sua saída é confiável e usa
 * MathML, que a sanitização descartaria.
 */
const ATTRIBUTES = defaultSchema.attributes ?? {};

const SCHEMA: Schema = {
  ...defaultSchema,
  attributes: {
    ...ATTRIBUTES,
    // Cercas de matemática viram `<code class="language-math math-display">`;
    // sem as classes o KaTeX não sabe se é bloco ou inline.
    code: [...(ATTRIBUTES.code ?? []), ["className", /^math-/]],
    // Cores pontuais em HTML bruto (`<span style="color:…">`) são comuns em
    // respostas de modelo. `rehypeRestrictStyles` filtra o que é permitido.
    span: [...(ATTRIBUTES.span ?? []), "style"],
    div: [...(ATTRIBUTES.div ?? []), "style"],
  },
  protocols: {
    ...defaultSchema.protocols,
    // Imagens geradas/coladas podem vir embutidas como data URI.
    src: ["http", "https", "data"],
  },
  tagNames: [...(defaultSchema.tagNames ?? []), "u", "mark"],
};

const KATEX_OPTIONS = {
  strict: "ignore" as const,
  trust: false,
  errorColor: "#f87171",
};

/**
 * O GFM já prefixa os `id` das notas de rodapé com `user-content-` e aponta
 * para eles com `#user-content-…`. A sanitização prefixa de novo (proteção
 * contra `id` forjado), o que quebraria o link. Aqui o prefixo é removido antes
 * da sanitização, que então o recoloca uma única vez; `href` não é prefixado,
 * então continua casando.
 */
function rehypeStripUserContentIds() {
  return (tree: Root) => {
    visit(tree, "element", (element: Element) => {
      const id = element.properties.id;
      if (typeof id === "string" && id.startsWith("user-content-")) {
        element.properties.id = id.slice("user-content-".length);
      }
    });
  };
}

export const REMARK_PLUGINS: PluggableList = [
  remarkGfm,
  remarkMath,
  remarkBreaks,
];

export const REHYPE_PLUGINS: PluggableList = [
  rehypeRaw,
  rehypeStripUserContentIds,
  [rehypeSanitize, SCHEMA],
  rehypeRestrictStyles,
  [rehypeKatex, KATEX_OPTIONS],
];

/** Normaliza o texto recebido antes do parse (LaTeX solto do OMP). */
export function prepareMarkdown(source: string): string {
  return expandLatexColors(source);
}
