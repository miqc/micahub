/** Números grandes em escala legível, como no painel do provedor. */
export function formatTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  const compact = (value: number, digits: number) =>
    value.toLocaleString("pt-BR", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  if (tokens >= 1_000_000_000) return `${compact(tokens / 1_000_000_000, 2)} bi`;
  if (tokens >= 1_000_000) return `${compact(tokens / 1_000_000, 1)} mi`;
  if (tokens >= 1_000) return `${compact(tokens / 1_000, 1)} mil`;
  return tokens.toLocaleString("pt-BR");
}

/** Custo em dólar, com precisão suficiente para frações de centavo. */
export function formatCost(cost: number): string {
  if (!Number.isFinite(cost) || cost <= 0) return "US$ 0";
  if (cost >= 1) return `US$ ${cost.toFixed(2).replace(".", ",")}`;
  if (cost >= 0.01) return `US$ ${cost.toFixed(3).replace(".", ",")}`;
  return `US$ ${cost.toFixed(4).replace(".", ",")}`;
}

/** Fatia do total, de 0 a 1. */
export function share(value: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(1, value / total);
}
