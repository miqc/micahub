import { motion } from "motion/react";
import { useMemo, useState } from "react";
import { fadeIn, quick } from "../lib/motion";
import {
  filterCatalog,
  formatMtok,
  modelKey,
  sortCatalog,
  type CatalogSort,
} from "../lib/models";
import { relativeTime } from "../lib/time";
import { inTauri } from "../hooks/useOmpSession";
import type { ModelsController } from "../hooks/useModels";
import type { CatalogModel, PriceTier } from "../types";
import { Icon } from "./icons";

function formatContext(tokens: number | null): string | null {
  if (typeof tokens !== "number" || tokens <= 0) return null;
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
  }
  return `${Math.round(tokens / 1000)}k`;
}

/** Percentual de acerto de cache, quando a InferHub publica. */
function formatCache(rate: number | null): string | null {
  if (typeof rate !== "number" || !Number.isFinite(rate)) return null;
  return `${Math.round(rate * 100)}% cache`;
}

function PriceBlock({
  model,
  open,
  onToggle,
}: {
  model: CatalogModel;
  open: boolean;
  onToggle: () => void;
}) {
  const official =
    model.officialInput != null || model.officialOutput != null
      ? `${formatMtok(model.officialInput)} → ${formatMtok(model.officialOutput)}`
      : null;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      title={
        official
          ? `Oficial do upstream: ${official}. Clique para ver as faixas.`
          : "Clique para ver as faixas"
      }
      className="shrink-0 rounded-[8px] px-1 py-0.5 text-right transition-colors hover:bg-white/[0.04]"
    >
      <div className="flex items-center justify-end gap-2 tabular-nums">
        <span className="text-[10px] uppercase tracking-wide text-mist-500">in</span>
        <span className="min-w-[62px] text-[11.5px] text-mist-200">
          {formatMtok(model.input)}
        </span>
      </div>
      <div className="flex items-center justify-end gap-2 tabular-nums">
        <span className="text-[10px] uppercase tracking-wide text-mist-500">out</span>
        <span className="min-w-[62px] text-[11.5px] text-mist-200">
          {formatMtok(model.output)}
        </span>
      </div>
      <div className="mt-0.5 flex items-center justify-end gap-1 text-[9.5px] text-mist-500">
        US$/Mtok
        <Icon
          name="chevron-down"
          size={9}
          className={`shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </div>
    </button>
  );
}

function TierList({ label, tiers }: { label: string; tiers: PriceTier[] }) {
  if (tiers.length === 0) {
    return (
      <div>
        <div className="mb-1 text-[9.5px] uppercase tracking-wide text-mist-500">
          {label}
        </div>
        <p className="text-[10.5px] text-mist-500">Sem faixas publicadas.</p>
      </div>
    );
  }
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-[9.5px] uppercase tracking-wide text-mist-500">
        <span>{label}</span>
        <span>{tiers.length} faixas</span>
      </div>
      <ul className="space-y-0.5">
        {tiers.slice(0, 8).map((tier) => (
          <li
            key={tier.price}
            className="flex items-center justify-between gap-3 tabular-nums"
          >
            <span className="text-[10.5px] text-mist-300">
              {formatMtok(tier.price)}
            </span>
            <span className="text-[10px] text-mist-500">
              {tier.available} disp.
            </span>
          </li>
        ))}
        {tiers.length > 8 ? (
          <li className="text-[9.5px] text-mist-500">
            +{tiers.length - 8} faixas…
          </li>
        ) : null}
      </ul>
    </div>
  );
}

function ModelRow({
  model,
  inStack,
  favorite,
  disabled,
  onToggle,
  onToggleFavorite,
}: {
  model: CatalogModel;
  inStack: boolean;
  favorite: boolean;
  disabled: boolean;
  onToggle: () => void;
  onToggleFavorite: () => void;
}) {
  const [openTiers, setOpenTiers] = useState(false);
  const context = formatContext(model.contextWindow);
  const cache = formatCache(model.cacheHitRate);
  const canAdd = model.available;
  const badge = model.kind === "alias" ? "auto" : model.upstreamPrefix;
  const providers = model.availableProviders ?? 0;

  return (
    <motion.li
      layout="position"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={quick}
      className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-white/[0.04] px-3 py-2.5 last:border-b-0 hover:bg-white/[0.02]"
    >
      <div className="min-w-0 flex-1 basis-[260px]">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="truncate text-[12.5px] text-mist-100">
            {model.name}
          </span>
          {inStack ? (
            <span className="flex items-center gap-1 rounded bg-accent/[0.1] px-1.5 py-px text-[9.5px] text-accent/90">
              <span className="h-1 w-1 rounded-full bg-accent" />
              no stack
            </span>
          ) : null}
          {!canAdd ? (
            <span
              title="Nenhum provedor com preço publicado neste momento."
              className="rounded bg-white/[0.05] px-1.5 py-px text-[9.5px] text-mist-500"
            >
              sem provedor
            </span>
          ) : null}
          {model.free ? (
            <span className="rounded bg-white/[0.05] px-1.5 py-px text-[9.5px] text-mist-400">
              grátis
            </span>
          ) : null}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[10.5px] text-mist-500">
          <span className="font-mono">{model.id}</span>
          <span className="text-mist-500">·</span>
          <span className="truncate">{model.upstream}</span>
          {badge ? (
            <span className="rounded bg-white/[0.05] px-1 py-px font-mono text-[9px] text-mist-400">
              {badge}
            </span>
          ) : null}
          {model.reasoningLevels.length > 0 ? (
            <span
              title={`Níveis de raciocínio: ${model.reasoningLevels.join(", ")}`}
              className="rounded bg-accent/[0.08] px-1 py-px text-[9px] text-accent/80"
            >
              raciocínio
            </span>
          ) : null}
          {cache ? (
            <span title="Acerto de cache nas últimas 24 h">{cache}</span>
          ) : null}
          {context ? <span>{context} contexto</span> : null}
          {providers > 0 ? <span>{providers} disp.</span> : null}
        </div>
      </div>

      <button
        type="button"
        onClick={onToggleFavorite}
        aria-pressed={favorite}
        aria-label={
          favorite ? `Remover ${model.name} dos favoritos` : `Favoritar ${model.name}`
        }
        title={favorite ? "Remover dos favoritos" : "Favoritar"}
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[9px] border transition-colors ${
          favorite
            ? "border-accent/30 bg-accent/[0.1] text-accent"
            : "border-transparent text-mist-500 hover:border-white/[0.09] hover:bg-white/[0.04] hover:text-mist-200"
        }`}
      >
        <Icon
          name="star"
          size={12}
          className={favorite ? "fill-current" : undefined}
        />
      </button>

      <PriceBlock
        model={model}
        open={openTiers}
        onToggle={() => setOpenTiers((value) => !value)}
      />

      <button
        type="button"
        onClick={onToggle}
        disabled={disabled || (!canAdd && !inStack)}
        title={
          inStack
            ? "Remover do stack do chat"
            : canAdd
              ? "Adicionar ao stack do chat"
              : "Sem provedor disponível no momento"
        }
        className={`flex h-7 shrink-0 items-center gap-1.5 rounded-[9px] border px-2 text-[10.5px] transition-colors disabled:cursor-default disabled:opacity-40 ${
          inStack
            ? "border-white/[0.09] text-mist-300 hover:border-red-400/30 hover:bg-red-400/[0.06] hover:text-red-300"
            : "border-accent/25 bg-accent/[0.08] text-accent/90 hover:border-accent/40 hover:bg-accent/[0.14]"
        }`}
      >
        <Icon name={inStack ? "close" : "plus"} size={10} />
        {inStack ? "Remover" : "Adicionar"}
      </button>

      {openTiers ? (
        <div className="basis-full rounded-[9px] border border-white/[0.05] bg-ink-950/60 px-3 py-2">
          <div className="grid gap-4 sm:grid-cols-2">
            <TierList label="Entrada" tiers={model.inputTiers ?? []} />
            <TierList label="Saída" tiers={model.outputTiers ?? []} />
          </div>
        </div>
      ) : null}
    </motion.li>
  );
}

export function ModelsPanel({
  models,
  streaming,
  onToggle,
  onClose,
}: {
  models: ModelsController;
  /** Um turno em andamento adia o reinício do OMP que aplica o stack. */
  streaming: boolean;
  onToggle: (id: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [upstream, setUpstream] = useState("");
  const [onlyStack, setOnlyStack] = useState(false);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [sort, setSort] = useState<CatalogSort>("default");
  const state = models.state;
  const stack = useMemo(
    () => new Set(state?.stack ?? []),
    [state?.stack],
  );
  const stackOrder = useMemo(
    () => new Map((state?.stack ?? []).map((id, index) => [id, index])),
    [state?.stack],
  );
  const favorites = useMemo(
    () => new Set(state?.favorites ?? []),
    [state?.favorites],
  );

  const upstreams = useMemo(() => {
    const names = new Set<string>();
    for (const model of state?.models ?? []) names.add(model.upstream);
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [state?.models]);

  const visible = useMemo(
    () =>
      sortCatalog(
        filterCatalog(state?.models ?? [], {
          query,
          upstream,
          onlyStack,
          stack,
          favorites,
          onlyFavorites,
        }),
        sort,
        stackOrder,
      ),
    [
      state?.models,
      query,
      upstream,
      onlyStack,
      stack,
      favorites,
      onlyFavorites,
      sort,
      stackOrder,
    ],
  );

  const total = state?.models.length ?? 0;
  const stackCount = state?.stack.length ?? 0;
  const favoriteCount = state?.favorites.length ?? 0;
  const lastSync = state?.syncedAt
    ? relativeTime(state.syncedAt) === "agora"
      ? "agora"
      : `há ${relativeTime(state.syncedAt)}`
    : "nunca sincronizado";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-ink-950">
      <div className="mx-auto w-full max-w-[920px] px-6 py-5">
        <motion.header
          variants={fadeIn}
          initial="hidden"
          animate="show"
          className="flex items-start gap-3"
        >
          <div className="min-w-0 flex-1">
            <h1 className="text-[15px] font-medium text-mist-100">Modelos</h1>
            <p className="mt-0.5 text-[11.5px] text-mist-500">
              Catálogo público da InferHub. Só os modelos no stack aparecem no
              seletor do chat.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void models.sync(true)}
            disabled={models.syncing}
            aria-label="Atualizar catálogo de modelos"
            title="Atualizar preços agora"
            className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] text-mist-400 transition-colors hover:bg-white/[0.06] hover:text-mist-100 disabled:opacity-40"
          >
            <Icon
              name="refresh"
              size={12}
              className={models.syncing ? "animate-spin-slow" : undefined}
            />
            {models.syncing ? "Sincronizando" : "Atualizar"}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar painel de modelos"
            title="Voltar para a conversa"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-mist-400 transition-colors hover:bg-white/[0.06] hover:text-mist-100"
          >
            <Icon name="close" size={12} />
          </button>
        </motion.header>

        {!inTauri ? (
          <p className="mt-6 flex items-center gap-2 text-[11.5px] text-mist-500">
            <Icon name="warning" size={12} />
            O catálogo é consultado pelo app desktop.
          </p>
        ) : null}

        {models.error ? (
          <p className="mt-3 flex items-start gap-1.5 rounded-card border border-amber-400/25 bg-amber-400/[0.06] px-3 py-2 text-[11.5px] leading-4 text-amber-200/90">
            <Icon name="warning" size={11} className="mt-[3px] shrink-0" />
            <span className="min-w-0 flex-1 break-words">
              {models.error} O catálogo em cache continua disponível.
            </span>
          </p>
        ) : null}

        {state?.warning ? (
          <p className="mt-3 flex items-start gap-1.5 rounded-card border border-amber-400/25 bg-amber-400/[0.06] px-3 py-2 text-[11.5px] leading-4 text-amber-200/90">
            <Icon name="warning" size={11} className="mt-[3px] shrink-0" />
            <span className="min-w-0 flex-1 break-words">{state.warning}</span>
          </p>
        ) : null}

        <div className="mt-4 flex flex-wrap items-end gap-x-4 gap-y-2">
          <div className="flex items-baseline gap-1.5">
            <span className="text-[15px] tabular-nums text-mist-100">{total}</span>
            <span className="text-[10.5px] text-mist-500">modelos</span>
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-[15px] tabular-nums text-accent/90">
              {stackCount}
            </span>
            <span className="text-[10.5px] text-mist-500">no stack</span>
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-[15px] tabular-nums text-mist-200">
              {favoriteCount}
            </span>
            <span className="text-[10.5px] text-mist-500">
              {favoriteCount === 1 ? "favorito" : "favoritos"}
            </span>
          </div>
          <span className="ml-auto flex items-center gap-1 text-[10.5px] text-mist-500">
            <Icon name="clock" size={10} />
            {lastSync}
          </span>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label className="relative flex h-8 min-w-[200px] flex-1 items-center gap-2 rounded-[9px] border border-white/[0.08] bg-ink-900 px-2.5">
            <Icon name="search" size={12} className="shrink-0 text-mist-500" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Buscar por nome, id ou provedor…"
              spellCheck={false}
              className="w-full bg-transparent text-[11.5px] text-mist-100 outline-none placeholder:text-mist-500"
            />
          </label>
          <select
            value={upstream}
            onChange={(event) => setUpstream(event.target.value)}
            aria-label="Filtrar por provedor"
            className="h-8 rounded-[9px] border border-white/[0.08] bg-ink-900 px-2 text-[11px] text-mist-300 outline-none focus:border-accent/40"
          >
            <option value="">Todos os provedores</option>
            {upstreams.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <select
            value={sort}
            onChange={(event) => setSort(event.target.value as CatalogSort)}
            aria-label="Ordenar modelos"
            className="h-8 rounded-[9px] border border-white/[0.08] bg-ink-900 px-2 text-[11px] text-mist-300 outline-none focus:border-accent/40"
          >
            <option value="default">Ordem padrão</option>
            <option value="cheapest">Mais baratos primeiro</option>
            <option value="available">Mais disponíveis</option>
          </select>
          <button
            type="button"
            onClick={() => setOnlyStack((value) => !value)}
            aria-pressed={onlyStack}
            className={`flex h-8 items-center gap-1.5 rounded-[9px] border px-2.5 text-[10.5px] transition-colors ${
              onlyStack
                ? "border-accent/30 bg-accent/[0.1] text-accent/90"
                : "border-white/[0.08] text-mist-400 hover:bg-white/[0.04] hover:text-mist-200"
            }`}
          >
            <Icon name="layers" size={11} />
            Só o stack
          </button>
          <button
            type="button"
            onClick={() => setOnlyFavorites((value) => !value)}
            aria-pressed={onlyFavorites}
            className={`flex h-8 items-center gap-1.5 rounded-[9px] border px-2.5 text-[10.5px] transition-colors ${
              onlyFavorites
                ? "border-accent/30 bg-accent/[0.1] text-accent/90"
                : "border-white/[0.08] text-mist-400 hover:bg-white/[0.04] hover:text-mist-200"
            }`}
          >
            <Icon
              name="star"
              size={11}
              className={onlyFavorites ? "fill-current" : undefined}
            />
            Favoritos
          </button>
        </div>

        {streaming ? (
          <p className="mt-3 flex items-center gap-1.5 text-[10.5px] text-mist-500">
            <Icon name="spinner" size={10} className="animate-spin-slow" />
            Há um turno em andamento: alterações do stack são aplicadas ao
            terminar.
          </p>
        ) : null}

        <div className="mt-3 overflow-hidden rounded-card border border-white/[0.07] bg-ink-900">
          {state === null ? (
            <p className="flex items-center gap-2 px-3 py-6 text-[11.5px] text-mist-500">
              <Icon name="spinner" size={12} className="animate-spin-slow" />
              Carregando catálogo…
            </p>
          ) : visible.length === 0 ? (
            <div className="px-3 py-8 text-center">
              <p className="text-[11.5px] text-mist-400">
                {state.models.length === 0
                  ? "Nenhum modelo em cache ainda."
                  : "Nenhum modelo corresponde aos filtros."}
              </p>
              {state.models.length === 0 ? (
                <button
                  type="button"
                  onClick={() => void models.sync(true)}
                  disabled={models.syncing || models.saving}
                  className="mt-2 rounded-md border border-white/[0.1] px-2.5 py-1 text-[11px] text-mist-200 transition-colors hover:border-white/[0.18] hover:bg-white/[0.05] disabled:opacity-40"
                >
                  Consultar a InferHub
                </button>
              ) : null}
            </div>
          ) : (
            <ul>
              {visible.map((model) => (
                <ModelRow
                  key={modelKey(model)}
                  model={model}
                  inStack={stack.has(model.id)}
                  favorite={favorites.has(modelKey(model))}
                  disabled={models.syncing || models.saving}
                  onToggle={() => onToggle(model.id)}
                  onToggleFavorite={() =>
                    void models.toggleFavorite(modelKey(model))
                  }
                />
              ))}
            </ul>
          )}
        </div>

        <p className="mt-4 flex items-start gap-1.5 border-t border-white/[0.05] pt-3 text-[10.5px] leading-4 text-mist-500">
          <Icon name="bolt" size={10} className="mt-[3px] shrink-0" />
          <span>
            Preços são o menor ask publicado por modelo na InferHub (US$ por
            milhão de tokens); o oficial do upstream aparece no tooltip. Como
            a InferHub não publica tarifa de cache, leitura/escrita usam o preço
            de entrada no OMP. A sincronização automática acontece a cada 6 h e
            ao abrir o app.
          </span>
        </p>
      </div>
    </div>
  );
}
