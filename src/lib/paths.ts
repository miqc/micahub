/** Último segmento do caminho, aceitando separadores do Windows e de POSIX. */
export function basename(path: string) {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/**
 * Compara caminhos como o backend faz: separador `/`, sem prefixo verbatim,
 * sem barra final e sem diferenciar caixa.
 */
export function samePath(a: string | null, b: string | null) {
  if (!a || !b) return false;
  const normalize = (value: string) => {
    let path = value.trim().replace(/\\/g, "/").replace(/^\/\/\?\//, "");
    while (path.length > 3 && path.endsWith("/")) path = path.slice(0, -1);
    return /^[a-zA-Z]:/.test(path) ? path.toLowerCase() : path;
  };
  return normalize(a) === normalize(b);
}
