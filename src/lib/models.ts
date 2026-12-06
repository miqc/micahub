import type { CatalogModel } from "../types";

/**
 * Alterna um modelo no stack preservando a ordem escolhida. A ordem é a do
 * clique do usuário; o backend só deduplica e valida os ids.
 */
export function toggleStack(stack: string[], id: string): string[] {
  return stack.includes(id)
    ? stack.filter((item) => item !== id)
    : [...stack, id];
}

/** Preço em US$ por milhão de tokens, com precisão para frações de centavo. */
export function formatMtok(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return "—";
  }
  const digits = value >= 1 ? 2 : value >= 0.01 ? 3 : 4;
  return `US$ ${value.toFixed(digits).replace(".", ",")}`;
}

/**
 * Identidade de um modelo no catálogo. O mesmo `id` pode ser servido por
 * provedores diferentes com preços diferentes, então o provedor faz parte da
 * chave — favoritos e stack nunca confundem os dois.
 */
export function modelKey(model: { provider: string; id: string }): string {
  return `${model.provider}::${model.id}`;
}

export type CatalogSort = "default" | "cheapest" | "available";

/**
 * Ordena o catálogo. `default` mantém o stack primeiro (na ordem escolhida) e
 * o resto alfabético; os outros modos são globais, como no site da InferHub.
 */
export function sortCatalog(
  models: CatalogModel[],
  mode: CatalogSort,
  stackOrder: Map<string, number>,
): CatalogModel[] {
  const ordered = [...models];
  if (mode === "cheapest") {
    return ordered.sort(
      (a, b) =>
        (a.input ?? Infinity) - (b.input ?? Infinity) ||
        (a.output ?? Infinity) - (b.output ?? Infinity) ||
        a.name.localeCompare(b.name),
    );
  }
  if (mode === "available") {
    return ordered.sort(
      (a, b) =>
        (b.availableProviders ?? 0) - (a.availableProviders ?? 0) ||
        (a.input ?? Infinity) - (b.input ?? Infinity) ||
        a.name.localeCompare(b.name),
    );
  }
  return ordered.sort((a, b) => {
    const left = stackOrder.get(a.id);
    const right = stackOrder.get(b.id);
    if (left != null && right != null) return left - right;
    if (left != null) return -1;
    if (right != null) return 1;
    return a.name.localeCompare(b.name);
  });
}

export type CatalogFilter = {
  query: string;
  upstream: string;
  onlyStack: boolean;
  stack: Set<string>;
  /** Chaves favoritadas (`modelKey`). */
  favorites?: Set<string>;
  onlyFavorites?: boolean;
};

/** Busca por nome/id/upstream e filtros do painel de modelos. */
export function filterCatalog(
  models: CatalogModel[],
  { query, upstream, onlyStack, stack, favorites, onlyFavorites }: CatalogFilter,
): CatalogModel[] {
  const needle = query.trim().toLowerCase();
  return models.filter((model) => {
    if (onlyStack && !stack.has(model.id)) return false;
    if (onlyFavorites && !favorites?.has(modelKey(model))) return false;
    if (upstream && model.upstream !== upstream) return false;
    if (!needle) return true;
    return `${model.name} ${model.id} ${model.upstream} ${model.upstreamPrefix}`
      .toLowerCase()
      .includes(needle);
  });
}

/**
 * Modelo para abrir uma conversa cujo modelo gravado não existe mais.
 *
 * O OMP aborta ao restaurar a sessão quando o modelo saiu do catálogo
 * (`SessionModelRestoreError`) e o processo morre antes de ficar utilizável.
 * Aqui a decisão é só de quem abre: se o modelo gravado está disponível,
 * `null` — o OMP restaura sozinho e a conversa mantém o modelo dela.
 */
export function resumeModelFallback(
  stored: string | null | undefined,
  available: { provider: string; id: string; name?: string | null }[],
  preferred?: { provider: string | null; id: string | null } | null,
): { ref: string; label: string } | null {
  if (!stored || available.length === 0) return null;
  const known = available.some(
    (item) => `${item.provider}/${item.id}` === stored || item.id === stored,
  );
  if (known) return null;

  const current = preferred
    ? available.find(
        (item) =>
          item.provider === preferred.provider && item.id === preferred.id,
      )
    : undefined;
  const chosen = current ?? available[0];
  return { ref: `${chosen.provider}/${chosen.id}`, label: chosen.name ?? chosen.id };
}
