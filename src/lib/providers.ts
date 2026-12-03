/**
 * Provedores de IA que o MicaHub sabe configurar.
 *
 * A lista é o único ponto a mexer para acrescentar um provedor novo: a tela de
 * Configurações percorre este array e o backend valida o id contra a mesma
 * relação. Hoje só o InferHub tem cliente de API implementado.
 */
export type ProviderInfo = {
  id: string;
  name: string;
  /** O que o provedor oferece, em uma linha. */
  description: string;
  /** Formato esperado da chave, mostrado no campo. */
  keyHint: string;
  /** Onde o usuário cria a chave (texto, sem abrir navegador). */
  keyLocation: string;
  /** Ainda sem cliente de API: aparece como "em breve". */
  available: boolean;
};

export const PROVIDERS: ProviderInfo[] = [
  {
    id: "inferhub",
    name: "InferHub",
    description:
      "Consumo, custo e economia da sua conta, direto da API de gestão.",
    keyHint: "sk-airo-…",
    keyLocation: "inferhub.dev → Dashboard → API keys",
    available: true,
  },
];

export function providerById(id: string): ProviderInfo | undefined {
  return PROVIDERS.find((provider) => provider.id === id);
}
