/**
 * O OMP devolve `\textcolor{cor}{texto}`, `\colorbox{cor}{texto}` e
 * `\fcolorbox{borda}{fundo}{texto}` soltos no texto, sem os delimitadores
 * `$…$` que o KaTeX exige. Aqui eles são envolvidos em matemática inline,
 * ignorando cercas de código e trechos que já estão dentro de `$…$`/`$$…$$`.
 */
const PATTERN =
  /\\(?:fcolorbox\{[^{}]*\}\{[^{}]*\}|textcolor\{[^{}]*\}|colorbox\{[^{}]*\})\{[^{}]*\}/g;

/** `true` quando `index` cai dentro de matemática já delimitada na linha. */
function insideMath(line: string, index: number): boolean {
  let inInline = false;
  let inDisplay = false;
  for (let cursor = 0; cursor < index; cursor++) {
    if (line[cursor] !== "$" || line[cursor - 1] === "\\") continue;
    if (line[cursor + 1] === "$") {
      inDisplay = !inDisplay;
      cursor++;
      continue;
    }
    if (!inDisplay) inInline = !inInline;
  }
  return inInline || inDisplay;
}

export function expandLatexColors(source: string): string {
  if (
    !source.includes("\\textcolor") &&
    !source.includes("\\colorbox") &&
    !source.includes("\\fcolorbox")
  ) {
    return source;
  }

  let inFence = false;
  let fenceMarker = "";
  return source
    .split("\n")
    .map((line) => {
      const fence = /^\s*(```+|~~~+)/.exec(line);
      if (fence) {
        if (!inFence) {
          inFence = true;
          fenceMarker = fence[1][0];
        } else if (line.trim().startsWith(fenceMarker.repeat(3))) {
          inFence = false;
        }
        return line;
      }
      if (inFence) return line;
      return line.replace(PATTERN, (match, offset: number) =>
        insideMath(line, offset) ? match : `$${match}$`,
      );
    })
    .join("\n");
}
