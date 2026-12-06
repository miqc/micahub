import type { CatalogModel } from "../types";

/**
 * Regras do onboarding de primeira inicialização.
 *
 * Tudo aqui é função pura: a etapa em que a experiência começa e o recorte do
 * catálogo. A interface só aplica — assim as regras ficam testáveis sem janela
 * e sem backend.
 */

export type OnboardingStep = "welcome" | "key" | "stack";

export type OnboardingFacts = {
  completed: boolean;
  keyConfigured: boolean;
  stackLen: number;
};

/**
 * Onde a experiência começa — ou `null` quando não há nada a configurar.
 *
 * Primeira abertura (nada configurado) recebe as boas-vindas. Quem já tem chave
 * cai direto na seleção de modelos; quem perdeu a credencial volta só à etapa
 * de conexão. Concluída uma vez, não volta: ajustes depois são feitos nas
 * configurações normais.
 */
export function initialStep(facts: OnboardingFacts): OnboardingStep | null {
  if (facts.completed) return null;
  if (!facts.keyConfigured) {
    return facts.stackLen === 0 ? "welcome" : "key";
  }
  return facts.stackLen === 0 ? "stack" : null;
}

/** Capacidades que os dados do catálogo realmente informam. */
export type Capability = "reasoning" | "vision" | "free" | "cache";

export const CAPABILITY_LABELS: Record<Capability, string> = {
  reasoning: "Raciocínio",
  vision: "Visão",
  free: "Grátis",
  cache: "Cache",
};

/**
 * Capacidades de um modelo, deduzidas só dos metadados publicados.
 *
 * `vision` olha as modalidades de entrada (`image`, ou `vision` em versões
 * antigas do catálogo). Não existe filtro de "programação": o catálogo não
 * classifica modelos por área, e inventar isso seria adivinhar.
 */
export function capabilitiesOf(model: CatalogModel): Capability[] {
  const found: Capability[] = [];
  if (model.reasoningLevels.length > 0) found.push("reasoning");
  if (
    model.modalities.some((item) => {
      const value = item.toLowerCase();
      return value === "image" || value === "vision";
    })
  ) {
    found.push("vision");
  }
  if (model.free) found.push("free");
  if (model.supportsCache) found.push("cache");
  return found;
}

export type StackFilter = {
  query: string;
  upstream: string;
  capabilities: Set<Capability>;
};

/**
 * Recorte do catálogo no seletor: busca por nome, id e provedor, mais os
 * filtros de capacidade. O modelo já no stack nunca some pelo filtro de
 * disponibilidade — remover algo que está selecionado precisa ser possível.
 */
export function filterStackCatalog(
  models: CatalogModel[],
  { query, upstream, capabilities }: StackFilter,
): CatalogModel[] {
  const needle = query.trim().toLowerCase();
  return models.filter((model) => {
    if (upstream && model.upstream !== upstream) return false;
    if (capabilities.size > 0) {
      const own = capabilitiesOf(model);
      for (const wanted of capabilities) {
        if (!own.includes(wanted)) return false;
      }
    }
    if (!needle) return true;
    return `${model.name} ${model.id} ${model.upstream} ${model.upstreamPrefix}`
      .toLowerCase()
      .includes(needle);
  });
}

/** Provedores presentes no catálogo, para o filtro. */
export function upstreamOptions(models: CatalogModel[]): string[] {
  const names = new Set<string>();
  for (const model of models) names.add(model.upstream);
  return [...names].sort((a, b) => a.localeCompare(b));
}

export type VirtualWindow = {
  /** Primeiro item renderizado. */
  start: number;
  /** Último item renderizado, exclusivo. */
  end: number;
  /** Altura acima da janela, que mantém a barra de rolagem no tamanho real. */
  paddingTop: number;
  paddingBottom: number;
};

/**
 * Janela de itens visíveis de uma lista de altura fixa.
 *
 * Renderizar centenas de linhas de uma vez custa caro em qualquer motor; com
 * altura fixa dá para calcular o recorte sem medir nada. `overscan` deixa uma
 * folga para a rolagem rápida não mostrar espaço vazio.
 */
export function virtualWindow(
  count: number,
  rowHeight: number,
  viewport: number,
  scrollTop: number,
  overscan = 6,
): VirtualWindow {
  if (count <= 0 || rowHeight <= 0) {
    return { start: 0, end: 0, paddingTop: 0, paddingBottom: 0 };
  }
  const first = Math.max(0, Math.floor(scrollTop / rowHeight));
  const visible = Math.max(1, Math.ceil(viewport / rowHeight));
  const start = Math.max(0, first - overscan);
  const end = Math.min(count, first + visible + overscan);
  return {
    start,
    end,
    paddingTop: start * rowHeight,
    paddingBottom: Math.max(0, (count - end) * rowHeight),
  };
}
