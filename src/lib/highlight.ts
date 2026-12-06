import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import markdown from "highlight.js/lib/languages/markdown";
import php from "highlight.js/lib/languages/php";
import powershell from "highlight.js/lib/languages/powershell";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { normalizeCodeLanguage, stripTrailingNewline } from "./markdown.ts";

/**
 * Realce de sintaxe do MicaHub.
 *
 * Só as linguagens usadas na prática são registradas: o pacote completo traria
 * ~190 grammars. O HTML gerado pelo highlight.js é escapado por ele mesmo, então
 * pode ser injetado com segurança; as cores vêm do CSS (`.md-code`).
 */
const LANGUAGES = {
  bash,
  c,
  cpp,
  csharp,
  css,
  diff,
  dockerfile,
  go,
  ini,
  java,
  javascript,
  json,
  kotlin,
  markdown,
  php,
  powershell,
  python,
  rust,
  sql,
  swift,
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
  cjs: "javascript",
  node: "javascript",
  py: "python",
  python3: "python",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  shellsession: "bash",
  yml: "yaml",
  md: "markdown",
  html: "xml",
  htm: "xml",
  svg: "xml",
  vue: "xml",
  rs: "rust",
  golang: "go",
  postgres: "sql",
  postgresql: "sql",
  psql: "sql",
  mysql: "sql",
  sqlite: "sql",
  patch: "diff",
  "c++": "cpp",
  cc: "cpp",
  h: "cpp",
  hpp: "cpp",
  cs: "csharp",
  "c#": "csharp",
  ps1: "powershell",
  pwsh: "powershell",
  ps: "powershell",
  kt: "kotlin",
  kts: "kotlin",
  docker: "dockerfile",
  containerfile: "dockerfile",
  toml: "ini",
  conf: "ini",
  properties: "ini",
  env: "ini",
  jsonc: "json",
  json5: "json",
  hcl: "ini",
};

/** Rótulo exibido no cabeçalho do bloco. */
const LABELS: Record<LanguageName, string> = {
  bash: "Bash",
  c: "C",
  cpp: "C++",
  csharp: "C#",
  css: "CSS",
  diff: "Diff",
  dockerfile: "Dockerfile",
  go: "Go",
  ini: "INI",
  java: "Java",
  javascript: "JavaScript",
  json: "JSON",
  kotlin: "Kotlin",
  markdown: "Markdown",
  php: "PHP",
  powershell: "PowerShell",
  python: "Python",
  rust: "Rust",
  sql: "SQL",
  swift: "Swift",
  typescript: "TypeScript",
  xml: "HTML",
  yaml: "YAML",
};

const DETECT: LanguageName[] = [
  "typescript",
  "javascript",
  "python",
  "rust",
  "go",
  "java",
  "php",
  "csharp",
  "kotlin",
  "swift",
  "cpp",
  "c",
  "bash",
  "powershell",
  "sql",
  "json",
  "yaml",
  "xml",
  "css",
  "diff",
  "dockerfile",
];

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
  const key = normalizeCodeLanguage(language);
  if (!key) return null;
  register();
  if (key in LANGUAGES) return key as LanguageName;
  return ALIASES[key] ?? null;
}

/** Rótulo legível para o cabeçalho; devolve o próprio texto quando desconhecida. */
export function languageLabel(language: string): string {
  const resolved = resolveLanguage(language);
  if (resolved) return LABELS[resolved];
  const raw = normalizeCodeLanguage(language);
  return raw ? raw : "Código";
}

export type Highlighted = {
  /** HTML já escapado pelo highlight.js. */
  html: string;
  /** Linguagem efetivamente usada. */
  language: LanguageName | null;
};

/** Acima disso o realce custa mais do que entrega: o bloco vira texto puro. */
const MAX_HIGHLIGHT = 40_000;

/** HTML realçado, ou `null` sem grammar — nesse caso o bloco vira texto puro. */
export function highlightCode(code: string, language: string): Highlighted | null {
  if (code.length > MAX_HIGHLIGHT) return null;
  const name = resolveLanguage(language);
  if (!name) return null;
  try {
    return {
      html: hljs.highlight(code, { language: name, ignoreIllegals: true }).value,
      language: name,
    };
  } catch {
    return null;
  }
}

/**
 * Detecção automática para cercas sem linguagem declarada. Só roda em blocos
 * pequenos: a heurística percorre todas as grammars candidatas e não vale o
 * custo em saídas grandes.
 */
export function highlightAuto(code: string): Highlighted | null {
  if (code.length > 6000 || code.trim() === "") return null;
  register();
  const result = hljs.highlightAuto(code, DETECT);
  if (!result.language || result.relevance < 6) return null;
  return { html: result.value, language: result.language as LanguageName };
}

/**
 * Prepara o bloco: resolve a linguagem, realça e devolve também o texto exato
 * para o botão de copiar (sem a quebra de linha final da cerca).
 *
 * `allowDetect` desliga a heurística de linguagem na cauda em streaming: o
 * bloco ainda está incompleto, a detecção mudaria de resultado a cada delta e
 * o rótulo do cabeçalho piscaria.
 */
export function renderCodeBlock(
  code: string,
  language: string,
  allowDetect = true,
): {
  html: string | null;
  language: string;
  label: string;
  copyText: string;
} {
  const copyText = stripTrailingNewline(code);
  const explicit = highlightCode(copyText, language);
  const detected =
    explicit ??
    (language || !allowDetect ? null : highlightAuto(copyText));
  return {
    html: detected?.html ?? null,
    language: detected?.language ?? normalizeCodeLanguage(language),
    label: language
      ? languageLabel(language)
      : detected?.language
        ? LABELS[detected.language]
        : "Código",
    copyText,
  };
}
