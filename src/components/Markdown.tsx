import {
  Children,
  isValidElement,
  memo,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import { highlightCode } from "../lib/highlight";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { openUrl } from "@tauri-apps/plugin-opener";
import { inTauri } from "../hooks/useOmpSession";
import { expandLatexColors } from "../lib/latex-colors";
import { Icon } from "./icons";

/** Abre o link no navegador do sistema, não dentro da janela do app. */
function openExternal(event: MouseEvent, href?: string) {
  if (!href) return;
  event.preventDefault();
  if (inTauri) {
    void openUrl(href).catch(() => undefined);
    return;
  }
  window.open(href, "_blank", "noopener,noreferrer");
}

/** Texto puro de uma árvore de nós React (o conteúdo do bloco de código). */
function textOf(children: ReactNode): string {
  let out = "";
  Children.forEach(children, (child) => {
    if (typeof child === "string" || typeof child === "number") {
      out += String(child);
    } else if (isValidElement<{ children?: ReactNode }>(child)) {
      out += textOf(child.props.children);
    }
  });
  return out;
}

/** Linguagem declarada na cerca do bloco (` ```python `). */
function languageOf(children: ReactNode): string {
  const first = Children.toArray(children)[0];
  if (!isValidElement<{ className?: string }>(first)) return "";
  return /language-([\w+#-]+)/.exec(first.props.className ?? "")?.[1] ?? "";
}

const CodeBlock = memo(function CodeBlock({
  code,
  language,
}: {
  code: string;
  language: string;
}) {
  const [copied, setCopied] = useState(false);
  const source = code.replace(/\n$/, "");
  const html = highlightCode(source, language);

  const copy = () => {
    if (!source) return;
    void navigator.clipboard
      ?.writeText(source)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1400);
      })
      .catch(() => undefined);
  };

  const label = language || "texto";

  return (
    <div className="group/code my-3 overflow-hidden rounded-[10px] border border-white/[0.07] bg-ink-900">
      <div className="flex h-8 items-center gap-2 border-b border-white/[0.05] px-3">
        <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-mist-500">
          {label}
        </span>
        <button
          type="button"
          onClick={copy}
          aria-label={copied ? "Copiado" : "Copiar código"}
          className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-mist-500 opacity-0 transition-colors hover:bg-white/[0.06] hover:text-mist-200 focus-visible:opacity-100 group-hover/code:opacity-100"
        >
          <Icon name={copied ? "check" : "file"} size={10} />
          {copied ? "copiado" : "copiar"}
        </button>
      </div>

      {html !== null ? (
        <pre className="md-code overflow-x-auto px-3 py-2.5 font-mono text-[12px] leading-5">
          <code
            className={`language-${language}`}
            // O highlight.js escapa o conteúdo antes de aplicar as marcações.
            dangerouslySetInnerHTML={{ __html: html }}
          />
        </pre>
      ) : (
        <pre className="overflow-x-auto px-3 py-2.5 font-mono text-[12px] leading-5 text-mist-200">
          {source}
        </pre>
      )}
    </div>
  );
});

const components: Components = {
  h1: ({ children }) => (
    <h1 className="mb-2.5 mt-5 text-[21px] font-semibold leading-7 tracking-[-0.02em] text-mist-100 first:mt-0">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mb-2 mt-5 text-[17px] font-semibold leading-6 tracking-[-0.01em] text-mist-100 first:mt-0">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mb-1.5 mt-4 text-[15px] font-semibold leading-5 text-mist-100 first:mt-0">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="mb-1 mt-3.5 text-[13.5px] font-semibold leading-5 text-mist-200 first:mt-0">
      {children}
    </h4>
  ),
  h5: ({ children }) => (
    <h5 className="mb-1 mt-3 text-[11.5px] font-semibold uppercase tracking-[0.08em] leading-4 text-mist-300 first:mt-0">
      {children}
    </h5>
  ),
  h6: ({ children }) => (
    <h6 className="mb-1 mt-3 text-[11px] font-semibold uppercase tracking-[0.12em] leading-4 text-mist-400 first:mt-0">
      {children}
    </h6>
  ),
  p: ({ children }) => (
    <p className="my-2 text-[13.5px] leading-6 text-mist-100 first:mt-0 last:mb-0">
      {children}
    </p>
  ),
  strong: ({ children }) => (
    <strong className="font-semibold text-mist-100">{children}</strong>
  ),
  em: ({ children }) => <em className="italic text-mist-200">{children}</em>,
  del: ({ children }) => (
    <del className="text-mist-400 line-through">{children}</del>
  ),
  a: ({ children, href }) => (
    <a
      href={href}
      onClick={(event) => openExternal(event, href)}
      className="break-words text-accent/90 underline decoration-accent/30 underline-offset-2 transition-colors hover:text-accent hover:decoration-accent/60"
    >
      {children}
    </a>
  ),
  ul: ({ children }) => (
    <ul className="my-2 flex list-disc flex-col gap-1 pl-5 text-[13.5px] leading-6 text-mist-100 marker:text-mist-500">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="my-2 flex list-decimal flex-col gap-1 pl-5 text-[13.5px] leading-6 text-mist-100 marker:text-mist-500">
      {children}
    </ol>
  ),
  li: ({ children, className }) => {
    const isTask = (className ?? "").includes("task-list-item");
    if (!isTask) return <li className="pl-0.5">{children}</li>;
    return (
      <li className="flex list-none items-start gap-2 pl-0 [&>p]:my-0">
        {children}
      </li>
    );
  },
  input: ({ checked }) => (
    <span
      aria-hidden="true"
      className={`mt-[3px] flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[4px] border ${
        checked
          ? "border-accent/50 bg-accent/15 text-accent"
          : "border-white/[0.2]"
      }`}
    >
      {checked ? <Icon name="check" size={9} strokeWidth={2.4} /> : null}
    </span>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-3 border-l-2 border-white/[0.14] pl-3 text-mist-300 [&>p]:text-mist-300">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-4 border-0 border-t border-white/[0.08]" />,
  code: ({ className, children }) =>
    className ? (
      <code className={`${className} font-mono`}>{children}</code>
    ) : (
      <code className="break-words rounded border border-white/[0.07] bg-ink-800 px-1.5 py-[1px] font-mono text-[12px] text-mist-100">
        {children}
      </code>
    ),
  pre: ({ children }) => (
    <CodeBlock code={textOf(children)} language={languageOf(children)} />
  ),
  table: ({ children }) => (
    <div className="my-3 overflow-x-auto rounded-[10px] border border-white/[0.07]">
      <table className="w-full border-collapse text-[12.5px] leading-5">
        {children}
      </table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="bg-white/[0.03] text-mist-200">{children}</thead>
  ),
  th: ({ children, style }) => (
    <th
      style={style}
      className="border-b border-white/[0.07] px-3 py-1.5 text-left font-semibold"
    >
      {children}
    </th>
  ),
  td: ({ children, style }) => (
    <td
      style={style}
      className="border-t border-white/[0.04] px-3 py-1.5 align-top text-mist-200"
    >
      {children}
    </td>
  ),
  img: ({ src, alt }) =>
    typeof src === "string" && src ? (
      <img
        src={src}
        alt={alt ?? ""}
        className="my-3 max-h-[420px] max-w-full rounded-[10px] border border-white/[0.07]"
      />
    ) : (
      <span className="text-[12px] italic text-mist-500">
        {alt ? `[imagem: ${alt}]` : "[imagem]"}
      </span>
    ),
};

/**
 * Resposta do agente em Markdown.
 *
 * GFM (tabelas, checklist, tachado), matemática com KaTeX, cores do LaTeX
 * escritas soltas no texto e realce de sintaxe por linguagem. `memo` evita
 * reparsear o histórico inteiro a cada token: só a mensagem que mudou muda.
 */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="markdown-body min-w-0 break-words">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeKatex, { throwOnError: false, strict: false }]]}
        components={components}
      >
        {expandLatexColors(text)}
      </ReactMarkdown>
    </div>
  );
});
