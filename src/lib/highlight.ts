import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

/**
 * Realce de sintaxe do MicaHub.
 *
 * Só as linguagens usadas na prática são registradas: o pacote completo traria
 * ~190 grammars. O HTML gerado pelo highlight.js é escapado por ele mesmo, então
 * pode ser injetado com segurança; as cores vêm do CSS (`.md-code`).
 */
const LANGUAGES = {
  bash,
  css,
  diff,
  go,
  javascript,
  json,
  markdown,
  python,
  rust,
  sql,
  typescript,
  xml,
  yaml,
} as const;

type LanguageName = keyof typeof LANGUAGES;

const ALIASES: Record<string, LanguageName> = {
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  py: "python",
  python3: "python",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  yml: "yaml",
  md: "markdown",
  html: "xml",
  htm: "xml",
  svg: "xml",
  rs: "rust",
  golang: "go",
  postgres: "sql",
  psql: "sql",
  patch: "diff",
};

let ready = false;
function register() {
  if (ready) return;
  for (const [name, grammar] of Object.entries(LANGUAGES)) {
    hljs.registerLanguage(name, grammar);
  }
  ready = true;
}

/** Nome canônico da linguagem, ou `null` quando não há grammar carregada. */
export function resolveLanguage(language: string): LanguageName | null {
  const key = language.trim().toLowerCase();
  if (!key) return null;
  register();
  if (key in LANGUAGES) return key as LanguageName;
  const alias = ALIASES[key];
  return alias && alias in LANGUAGES ? alias : null;
}

/** HTML realçado (já escapado pelo highlight.js), ou `null` sem grammar. */
export function highlightCode(code: string, language: string): string | null {
  const name = resolveLanguage(language);
  if (!name) return null;
  try {
    return hljs.highlight(code, { language: name, ignoreIllegals: true }).value;
  } catch {
    return null;
  }
}
