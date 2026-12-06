import { openUrl } from "@tauri-apps/plugin-opener";
import type { Element, ElementContent } from "hast";
import {
  createContext,
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import ReactMarkdown, {
  defaultUrlTransform,
  type Components,
} from "react-markdown";
import { inTauri } from "../hooks/useOmpSession";
import { renderCodeBlock } from "../lib/highlight";
import { findStableBoundary, softenStreamingMarkdown } from "../lib/markdown";
import {
  prepareMarkdown,
  REHYPE_PLUGINS,
  REMARK_PLUGINS,
} from "../lib/markdown-pipeline";
import { Icon } from "./icons";

/** Intervalo entre repinturas durante o streaming (~20 fps). */
const STREAM_FRAME_MS = 50;

/** `true` enquanto o texto desta subárvore ainda está chegando. */
const LiveContext = createContext(false);

/**
 * Links da resposta abrem fora da janela: navegar dentro do webview trocaria a
 * aplicação pela página e não haveria como voltar. Âncoras internas seguem o
 * comportamento nativo.
 */
function openExternal(href: string | undefined) {
  if (!href) return;
  if (inTauri) {
    void openUrl(href).catch(() => undefined);
    return;
  }
  window.open(href, "_blank", "noopener,noreferrer");
}

function textOf(node: ElementContent): string {
  if (node.type === "text") return node.value;
  if (node.type === "element") return node.children.map(textOf).join("");
  return "";
}

/** Cerca de código: `<pre><code class="language-ts">…</code></pre>`. */
function readFence(node: Element | undefined): {
  code: string;
  language: string;
} | null {
  const code = node?.children.find(
    (child): child is Element =>
      child.type === "element" && child.tagName === "code",
  );
  if (!code) return null;
  const raw = code.properties.className;
  const classes = Array.isArray(raw) ? raw.map(String) : [];
  const match = classes.find((name) => name.startsWith("language-"));
  return {
    code: code.children.map(textOf).join(""),
    language: match ? match.slice("language-".length) : "",
  };
}

/**
 * Bloco de código com cabeçalho, realce e cópia.
 *
 * O realce é memoizado por texto: durante o streaming só o bloco em construção
 * é reprocessado. A detecção de linguagem fica desligada enquanto o bloco está
 * incompleto — ela mudaria de resultado a cada fragmento e o rótulo do cabeçalho
 * piscaria; com a linguagem declarada na cerca, o realce é o mesmo do começo ao
 * fim. O que vai para a área de transferência é sempre o texto original, nunca
 * o HTML realçado.
 */
const CodeBlock = memo(function CodeBlock({
  code,
  language,
}: {
  code: string;
  language: string;
}) {
  const live = useContext(LiveContext);
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);

  const block = useMemo(
    () => renderCodeBlock(code, language, !live),
    [code, language, live],
  );

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  return (
    <div className="md-code-block group/code my-3 overflow-hidden rounded-[10px] border border-white/[0.07] bg-ink-900/80">
      <div className="flex h-8 items-center gap-2 border-b border-white/[0.05] pl-4 pr-1.5">
        <span className="min-w-0 flex-1 truncate text-[10.5px] font-medium uppercase tracking-[0.08em] text-mist-500">
          {block.label}
        </span>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard
              ?.writeText(block.copyText)
              .then(() => {
                setCopied(true);
                if (timer.current !== null) window.clearTimeout(timer.current);
                timer.current = window.setTimeout(
                  () => setCopied(false),
                  1600,
                );
              })
              .catch(() => undefined);
          }}
          aria-label={copied ? "Código copiado" : "Copiar código"}
          title={copied ? "Copiado" : "Copiar código"}
          className="flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[10.5px] text-mist-500 opacity-0 transition-colors hover:bg-white/[0.06] hover:text-mist-200 focus-visible:opacity-100 group-hover/code:opacity-100"
        >
          <Icon name={copied ? "check" : "file"} size={11} />
          {copied ? "copiado" : "copiar"}
        </button>
      </div>
      <pre className="md-code overflow-x-auto px-4 py-3 font-mono text-[12px] leading-5">
        {block.html !== null ? (
          <code
            className="hljs"
            dangerouslySetInnerHTML={{ __html: block.html }}
          />
        ) : (
          <code>{block.copyText}</code>
        )}
      </pre>
    </div>
  );
});

/** Junta as classes do elemento com as do tema, sem perder as do Markdown. */
function classes(...values: (string | undefined)[]) {
  return values.filter(Boolean).join(" ");
}

const COMPONENTS: Components = {
  p: ({ children }) => <p className="my-2">{children}</p>,
  h1: ({ children, id }) => (
    <h1
      id={id}
      className="mb-2 mt-5 text-[19px] font-semibold leading-7 tracking-tight text-mist-100"
    >
      {children}
    </h1>
  ),
  h2: ({ children, id, className }) => {
    // O GFM marca o rótulo das notas de rodapé com `sr-only`; manter as
    // classes do tema junto deixaria o título visível (a ordem das utilitárias
    // do Tailwind decide o vencedor, não a ordem no atributo).
    if (className?.includes("sr-only")) {
      return (
        <h2 id={id} className="sr-only">
          {children}
        </h2>
      );
    }
    return (
      <h2
        id={id}
        className={classes(
          "mb-2 mt-5 text-[16.5px] font-semibold leading-6 tracking-tight text-mist-100",
          className,
        )}
      >
        {children}
      </h2>
    );
  },
  h3: ({ children, id }) => (
    <h3
      id={id}
      className="mb-1.5 mt-4 text-[14.5px] font-semibold leading-5 text-mist-100"
    >
      {children}
    </h3>
  ),
  h4: ({ children, id }) => (
    <h4
      id={id}
      className="mb-1.5 mt-3.5 text-[13.5px] font-semibold text-mist-100"
    >
      {children}
    </h4>
  ),
  h5: ({ children, id }) => (
    <h5 id={id} className="mb-1 mt-3 text-[13px] font-semibold text-mist-200">
      {children}
    </h5>
  ),
  h6: ({ children, id }) => (
    <h6 id={id} className="mb-1 mt-3 text-[12.5px] font-semibold text-mist-300">
      {children}
    </h6>
  ),
  ul: ({ children, className }) => (
    <ul
      className={classes(
        "my-2 list-disc space-y-1 pl-5 marker:text-mist-500",
        className,
      )}
    >
      {children}
    </ul>
  ),
  ol: ({ children, className }) => (
    <ol
      className={classes(
        "my-2 list-decimal space-y-1 pl-5 marker:text-mist-500",
        className,
      )}
    >
      {children}
    </ol>
  ),
  li: ({ children, className, id }) => (
    <li
      id={id}
      className={classes(
        "pl-0.5 [&>ol]:my-1 [&>p]:my-0 [&>ul]:my-1",
        className,
        className?.includes("task-list-item") ? "-ml-1 list-none" : undefined,
      )}
    >
      {children}
    </li>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-2.5 border-l-2 border-white/[0.14] pl-3 text-mist-300 [&>p]:my-1">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-4 border-white/[0.08]" />,
  strong: ({ children }) => (
    <strong className="font-semibold text-mist-100">{children}</strong>
  ),
  em: ({ children }) => <em className="italic">{children}</em>,
  del: ({ children }) => (
    <del className="text-mist-500 line-through">{children}</del>
  ),
  a: ({ href, children, title, id }) => (
    <a
      id={id}
      href={href}
      title={title}
      onClick={(event) => {
        if (href?.startsWith("#")) return;
        event.preventDefault();
        openExternal(href);
      }}
      className="break-words text-accent/90 underline decoration-accent/30 underline-offset-2 transition-colors hover:text-accent hover:decoration-accent/70"
    >
      {children}
    </a>
  ),
  img: ({ src, alt, title }) => (
    <img
      src={typeof src === "string" ? src : undefined}
      alt={alt ?? ""}
      title={title}
      loading="lazy"
      decoding="async"
      className="my-2 inline-block max-h-[380px] max-w-full rounded-lg border border-white/[0.07] object-contain"
    />
  ),
  pre: ({ node, children }) => {
    const fence = readFence(node);
    if (!fence) {
      return (
        <pre className="md-code my-3 overflow-x-auto rounded-[10px] border border-white/[0.07] bg-ink-900/80 px-4 py-3 font-mono text-[12px] leading-5">
          {children}
        </pre>
      );
    }
    return <CodeBlock code={fence.code} language={fence.language} />;
  },
  code: ({ children }) => (
    <code className="rounded-[4px] border border-white/[0.06] bg-white/[0.05] px-1 py-[1px] font-mono text-[0.92em] text-mist-100">
      {children}
    </code>
  ),
  table: ({ children }) => (
    <div className="md-table my-3 overflow-x-auto rounded-[10px] border border-white/[0.07]">
      <table className="w-full border-collapse text-[12.5px] leading-5">
        {children}
      </table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="bg-white/[0.03]">{children}</thead>
  ),
  tr: ({ children }) => (
    <tr className="[&:last-child>td]:border-b-0">{children}</tr>
  ),
  th: ({ children, style }) => (
    <th
      style={style}
      className="border-b border-white/[0.09] px-3 py-1.5 text-left font-semibold text-mist-200"
    >
      {children}
    </th>
  ),
  td: ({ children, style }) => (
    <td
      style={style}
      className="border-b border-white/[0.05] px-3 py-1.5 text-left align-top text-mist-200"
    >
      {children}
    </td>
  ),
  input: ({ type, checked }) =>
    type === "checkbox" ? (
      <input
        type="checkbox"
        checked={Boolean(checked)}
        readOnly
        className="mr-1.5 translate-y-[1px] accent-[#6EE7A0]"
      />
    ) : null,
};

/**
 * Endereços aceitos nas mensagens.
 *
 * O padrão do react-markdown já limita protocolos e descarta `javascript:`.
 * A exceção aqui são imagens raster embutidas (`data:image/png;…`), que
 * modelos às vezes devolvem; SVG fica de fora de propósito.
 */
function transformUrl(url: string, key: string): string {
  if (
    key === "src" &&
    /^data:image\/(?:png|jpe?g|gif|webp|avif);/i.test(url)
  ) {
    return url;
  }
  return defaultUrlTransform(url);
}

/** Documento completo: usado no prefixo estável e nas mensagens finalizadas. */
const StaticMarkdown = memo(function StaticMarkdown({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={REMARK_PLUGINS}
      rehypePlugins={REHYPE_PLUGINS}
      components={COMPONENTS}
      urlTransform={transformUrl}
    >
      {text}
    </ReactMarkdown>
  );
});

/**
 * Avança a fronteira entre o Markdown já concluído e a cauda em construção.
 *
 * Como o texto só cresce durante o streaming, cada delta reexamina apenas a
 * partir da fronteira anterior. Texto editado (regeneração, histórico) invalida
 * o cache e recomeça.
 */
function useStableBoundary(source: string, enabled: boolean): number {
  const cache = useRef({ source: "", boundary: 0 });
  return useMemo(() => {
    if (!enabled) return 0;
    const previous = cache.current;
    const from = source.startsWith(previous.source) ? previous.boundary : 0;
    const boundary = findStableBoundary(source, from);
    cache.current = { source, boundary };
    return boundary;
  }, [source, enabled]);
}

/**
 * Limita a repintura do Markdown durante o streaming.
 *
 * Tokens chegam bem mais rápido do que um olho lê; reparsar o documento a cada
 * um deles só consome CPU. A exibição acompanha em ~20 fps e salta direto para
 * o texto final quando o streaming termina.
 */
function useThrottledText(text: string, streaming: boolean): string {
  const [shown, setShown] = useState(text);
  const pending = useRef(text);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    pending.current = text;
  }, [text]);

  useEffect(() => {
    if (shown === text) return;
    if (timer.current !== null) return;

    // Fim do streaming ou texto substituído (regeneração): sem motivo para
    // esperar o próximo quadro.
    if (!streaming || !text.startsWith(shown)) {
      setShown(text);
      return;
    }

    timer.current = window.setTimeout(() => {
      timer.current = null;
      setShown(pending.current);
    }, STREAM_FRAME_MS);
  }, [shown, text, streaming]);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  return streaming ? shown : text;
}

/**
 * Texto do agente em Markdown completo: GFM (tabelas, listas de tarefas,
 * riscado, autolinks), matemática (`$…$` e `$$…$$`), HTML bruto sanitizado e
 * blocos de código com realce, cabeçalho e cópia.
 *
 * Durante o streaming o documento é dividido em um prefixo já concluído —
 * memoizado, então só é reprocessado quando um bloco termina — e uma cauda
 * viva, reparseada a cada quadro. A cauda recebe também a suavização dos
 * delimitadores sem par (`**`, `$$`) para não exibir marcação literal enquanto
 * o fechamento não chega. O texto original nunca é alterado: copiar e o
 * histórico usam exatamente o que o modelo enviou.
 */
export const Markdown = memo(function Markdown({
  text,
  streaming,
}: {
  text: string;
  streaming?: boolean;
}) {
  const live = Boolean(streaming);
  const display = useThrottledText(text, live);
  const source = useMemo(() => prepareMarkdown(display), [display]);
  // Definições de referência (`[x]: url`) valem para o documento inteiro; um
  // corte no meio deixaria os links do prefixo sem destino.
  const splittable = useMemo(
    () => !/^ {0,3}\[[^\]]+\]:/m.test(source),
    [source],
  );
  const boundary = useStableBoundary(source, live && splittable);

  if (!live) {
    return (
      <div className="markdown break-words text-[13.5px] leading-6 text-mist-100">
        <StaticMarkdown text={source} />
      </div>
    );
  }

  const stable = boundary > 0 ? source.slice(0, boundary) : "";
  const tail = softenStreamingMarkdown(source.slice(boundary));

  return (
    <div className="markdown markdown-live break-words text-[13.5px] leading-6 text-mist-100">
      {stable ? <StaticMarkdown text={stable} /> : null}
      <LiveContext.Provider value>
        <StaticMarkdown text={tail} />
      </LiveContext.Provider>
    </div>
  );
});
