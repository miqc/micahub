import assert from "node:assert/strict";
import { test } from "node:test";

import type { Element, Root } from "hast";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";

import {
  findStableBoundary,
  normalizeCodeLanguage,
  sanitizeInlineStyle,
  softenStreamingMarkdown,
  stripTrailingNewline,
  trimUnclosedDisplayMath,
} from "../src/lib/markdown.ts";
import {
  REHYPE_PLUGINS,
  REMARK_PLUGINS,
} from "../src/lib/markdown-pipeline.ts";
import { expandLatexColors } from "../src/lib/latex-colors.ts";
import { renderCodeBlock } from "../src/lib/highlight.ts";

const render = (source: string): Root => {
  const processor = unified()
    .use(remarkParse)
    .use(REMARK_PLUGINS)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(REHYPE_PLUGINS);
  return processor.runSync(processor.parse(source)) as Root;
};

const elements = (tree: Root, tagName: string): Element[] => {
  const found: Element[] = [];
  const walk = (node: Root | Element) => {
    if ("children" in node) {
      for (const child of node.children) {
        if (child.type === "element") {
          if (child.tagName === tagName) found.push(child);
          walk(child);
        }
      }
    }
  };
  walk(tree);
  return found;
};

/* Streaming --------------------------------------------------------------- */

const tailOf = (source: string) => source.slice(findStableBoundary(source)).trim();

test("corte estável cai no início do bloco seguinte, após linha em branco", () => {
  const source = "primeiro parágrafo\n\nsegundo parágrafo";
  const boundary = findStableBoundary(source);
  assert.equal(source.slice(0, boundary).trim(), "primeiro parágrafo");
  assert.equal(tailOf(source), "segundo parágrafo");
});

test("corte estável não separa listas, tabelas nem citações", () => {
  for (const next of ["- item", "| a | b |", "> citação", "```ts\nx"]) {
    const source = `texto\n\n${next}`;
    assert.equal(findStableBoundary(source), 0, next);
  }
});

test("corte estável espera o fechamento da cerca de código", () => {
  const open = "```ts\nconst a = 1;\n";
  assert.equal(findStableBoundary(open), 0);

  const closed = `${open}\`\`\`\n\nDepois`;
  assert.equal(tailOf(closed), "Depois");
});

test("corte incremental alcança o mesmo ponto da varredura completa", () => {
  const chunks = [
    "intro",
    "intro\n\nparágrafo",
    "intro\n\nparágrafo\n\n# título",
    "intro\n\nparágrafo\n\n# título\n\n- lista",
    "intro\n\nparágrafo\n\n# título\n\n- lista\n\nfim",
  ];
  let boundary = 0;
  for (const source of chunks) {
    boundary = findStableBoundary(source, boundary);
    assert.equal(boundary, findStableBoundary(source), source);
  }
  assert.equal(boundary, findStableBoundary(chunks[chunks.length - 1]));
  assert.equal(tailOf(chunks[chunks.length - 1]).includes("- lista"), true);
});

test("delimitador ímpar some da cauda em streaming", () => {
  assert.equal(softenStreamingMarkdown("texto **negri"), "texto negri");
  assert.equal(softenStreamingMarkdown("**a** e **b"), "**a** e b");
  assert.equal(softenStreamingMarkdown("~~risca"), "risca");
  assert.equal(softenStreamingMarkdown("**a** e __b__"), "**a** e __b__");
});

test("suavização não toca em código", () => {
  const fenced = "```\n**não fechado\n```\n";
  assert.equal(softenStreamingMarkdown(fenced), fenced);
  const inline = "use `a ** b` aqui";
  assert.equal(softenStreamingMarkdown(inline), inline);
});

test("suavização também esconde matemática aberta, mesmo sem ênfase", () => {
  assert.equal(softenStreamingMarkdown("texto\n\n$$\nx + y"), "texto\n\n");
});

test("matemática em bloco aberta é escondida até fechar", () => {
  assert.equal(trimUnclosedDisplayMath("texto\n\n$$\nx + y"), "texto\n\n");
  const closed = "texto\n\n$$\nx + y\n$$";
  assert.equal(trimUnclosedDisplayMath(closed), closed);
  assert.equal(trimUnclosedDisplayMath("custa $$5 e $$6"), "custa $$5 e $$6");
});

/* Blocos de código -------------------------------------------------------- */

test("linguagem normalizada por alias e prefixo", () => {
  assert.equal(normalizeCodeLanguage("language-ts"), "ts");
  assert.equal(normalizeCodeLanguage("TSX title=app.tsx"), "tsx");
  assert.equal(normalizeCodeLanguage(""), "");
});

test("bloco copiado não leva a quebra de linha da cerca", () => {
  assert.equal(stripTrailingNewline("a\n"), "a");
  assert.equal(stripTrailingNewline("a\r\n"), "a");
  assert.equal(stripTrailingNewline("a"), "a");

  const block = renderCodeBlock("const a = 1;\n", "ts");
  assert.equal(block.copyText, "const a = 1;");
  assert.equal(block.label, "TypeScript");
  assert.match(block.html ?? "", /hljs-keyword/);
  // O realce não pode alterar o texto copiado.
  assert.equal(block.copyText.includes("<span"), false);
});

test("linguagem desconhecida cai em texto puro, sem perder o rótulo", () => {
  const block = renderCodeBlock("qualquer coisa\n", "nao-existe");
  assert.equal(block.html, null);
  assert.equal(block.label, "nao-existe");
  assert.equal(block.copyText, "qualquer coisa");
});

/* Pipeline ---------------------------------------------------------------- */

test("HTML bruto é sanitizado: scripts, handlers e javascript: somem", () => {
  const tree = render(
    [
      "<script>alert(1)</script>",
      "",
      "<img src=x onerror=\"alert(1)\">",
      "",
      '<a href="javascript:alert(1)">clique</a>',
      "",
      '<span style="color: red; background: url(javascript:alert(1))">cor</span>',
    ].join("\n"),
  );

  assert.equal(elements(tree, "script").length, 0);

  const [img] = elements(tree, "img");
  assert.equal(img.properties.onerror, undefined);

  const [link] = elements(tree, "a");
  assert.equal(link.properties.href, undefined);

  const [span] = elements(tree, "span");
  assert.equal(span.properties.style, "color: red");
});

test("notas de rodapé mantêm o rótulo oculto e o vínculo resolvido", () => {
  const tree = render("Texto[^1].\n\n[^1]: Nota.");
  const h2 = elements(tree, "h2");
  assert.equal(h2.length, 1);
  assert.deepEqual(h2[0].properties.className, ["sr-only"]);
  assert.equal(elements(tree, "section").length, 1);

  // O `id` da nota e o `href` da referência precisam casar depois da
  // sanitização — um prefixo a mais deixaria o link morto.
  const ids = elements(tree, "li")
    .map((node) => node.properties.id)
    .filter((id): id is string => typeof id === "string");
  const refs = elements(tree, "a")
    .map((node) => node.properties.href)
    .filter((href): href is string => typeof href === "string" && href.includes("fn-"));
  assert.equal(ids.length, 1);
  assert.equal(refs[0], `#${ids[0]}`);
});

test("HTML inofensivo continua disponível", () => {
  const tree = render("<details><summary>mais</summary>conteúdo</details>");
  assert.equal(elements(tree, "details").length, 1);
  assert.equal(elements(tree, "summary").length, 1);
});

test("matemática chega ao KaTeX como bloco e inline", () => {
  const tree = render("inline $a+b$\n\n$$\nx^2\n$$");
  const katex = elements(tree, "span").filter((node) =>
    Array.isArray(node.properties.className)
      ? node.properties.className.includes("katex")
      : false,
  );
  assert.equal(katex.length, 2);
  assert.equal(
    elements(tree, "span").some((node) =>
      Array.isArray(node.properties.className)
        ? node.properties.className.includes("katex-display")
        : false,
    ),
    true,
  );
});

test("tabela mantém alinhamento e lista de tarefas mantém checkbox", () => {
  const tree = render("| a | b |\n|:--|--:|\n| 1 | 2 |\n\n- [x] feito");
  const [th] = elements(tree, "th");
  assert.equal(th.properties.align, "left");

  const [checkbox] = elements(tree, "input");
  assert.equal(checkbox.properties.type, "checkbox");
  assert.equal(checkbox.properties.checked, true);
});

test("id forjado em HTML bruto é prefixado e não colide com a aplicação", () => {
  const tree = render('<div id="root">x</div>');
  const [div] = elements(tree, "div");
  assert.equal(div.properties.id, "user-content-root");
});

test("estilo inline só aceita propriedades seguras", () => {
  assert.equal(sanitizeInlineStyle("color: red; font-weight: 600"), "color: red; font-weight: 600");
  assert.equal(sanitizeInlineStyle("position: fixed"), "");
  assert.equal(sanitizeInlineStyle("background: url(http://x/y.png)"), "");
});

test("LaTeX solto do OMP é envolvido em matemática, fora de código", () => {
  assert.equal(
    expandLatexColors("\\textcolor{red}{olá}"),
    "$\\textcolor{red}{olá}$",
  );
  assert.equal(
    expandLatexColors("```\n\\textcolor{red}{x}\n```"),
    "```\n\\textcolor{red}{x}\n```",
  );
  assert.equal(
    expandLatexColors("já $\\textcolor{red}{x}$"),
    "já $\\textcolor{red}{x}$",
  );
});
