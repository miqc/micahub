/**
 * O OMP devolve `\textcolor{cor}{texto}`, `\colorbox{cor}{texto}` e
 * `\fcolorbox{borda}{fundo}{texto}` soltos no texto, sem os delimitadores
 * `$…$` que o KaTeX exige. Aqui eles são envolvidos em matemática inline,
 * ignorando cercas de código (```), onde o LaTeX deve continuar literal.
 */
const PATTERN =
  /\\(?:fcolorbox\{[^{}]*\}\{[^{}]*\}|textcolor\{[^{}]*\}|colorbox\{[^{}]*\})\{[^{}]*\}/g;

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
      return line.replace(PATTERN, (match) => `$${match}$`);
    })
    .join("\n");
}
