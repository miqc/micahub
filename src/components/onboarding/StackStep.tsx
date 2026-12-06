import { motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ModelsController } from "../../hooks/useModels";
import { quick } from "../../lib/motion";
import {
  CAPABILITY_LABELS,
  capabilitiesOf,
  filterStackCatalog,
  upstreamOptions,
  virtualWindow,
  type Capability,
} from "../../lib/onboarding";
import type { CatalogModel } from "../../types";
import { Icon } from "../icons";

const ROW_HEIGHT = 56;
/** Altura padrão da lista; a real é medida, para caber em janelas baixas. */
const VIEWPORT = 296;
const MIN_VIEWPORT = 168;

const CAPABILITIES: Capability[] = ["reasoning", "vision", "free", "cache"];

function contextLabel(tokens: number | null): string | null {
  if (typeof tokens !== "number" || tokens <= 0) return null;
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
  }
  return `${Math.round(tokens / 1000)}k`;
}

function ModelRow({
  model,
  selected,
  onToggle,
}: {
  model: CatalogModel;
  selected: boolean;
  onToggle: () => void;
}) {
  const caps = capabilitiesOf(model);
  const context = contextLabel(model.contextWindow);
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={selected}
      style={{ height: ROW_HEIGHT }}
      className={`flex w-full items-center gap-3 border-b border-white/[0.04] px-3 text-left transition-colors ${
        selected ? "bg-accent/[0.05]" : "hover:bg-white/[0.03]"
      }`}
    >
      <span
        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors ${
          selected
            ? "border-accent bg-accent text-ink-950"
            : "border-white/[0.16] text-transparent"
        }`}
      >
        <Icon name="check" size={10} strokeWidth={3} />
      </span>

      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="truncate text-[12px] text-mist-100">{model.name}</span>
          {model.free ? (
            <span className="shrink-0 rounded bg-white/[0.05] px-1 py-px text-[9px] text-mist-400">
              grátis
            </span>
          ) : null}
        </span>
        <span className="mt-0.5 flex items-center gap-1.5 overflow-hidden text-[10px] text-mist-500">
          <span className="truncate font-mono">{model.id}</span>
          <span aria-hidden>·</span>
          <span className="truncate">{model.upstream}</span>
          {context ? (
            <>
              <span aria-hidden>·</span>
              <span className="shrink-0">{context}</span>
            </>
          ) : null}
        </span>
      </span>

      <span className="flex shrink-0 items-center gap-1">
        {caps
          .filter((cap) => cap !== "free")
          .map((cap) => (
            <span
              key={cap}
              title={CAPABILITY_LABELS[cap]}
              className="rounded bg-white/[0.05] px-1.5 py-px text-[9px] text-mist-400"
            >
              {CAPABILITY_LABELS[cap]}
            </span>
          ))}
        {!model.available ? (
          <span
            title="Nenhum provedor com preço publicado agora."
            className="rounded bg-white/[0.04] px-1.5 py-px text-[9px] text-mist-500"
          >
            indisponível
          </span>
        ) : null}
      </span>
    </button>
  );
}

/**
 * Seleção do stack.
 *
 * O catálogo tem centenas de modelos: a lista é virtualizada por altura fixa,
 * o recorte é feito antes de renderizar e a seleção vive fora da lista — mudar
 * o stack não remonta as linhas nem perde a posição de rolagem.
 */
export function StackStep({
  models,
  onDone,
}: {
  models: ModelsController;
  onDone: () => Promise<void>;
}) {
  const catalog = models.state?.models ?? [];
  const [selected, setSelected] = useState<string[]>(
    () => models.state?.stack ?? [],
  );
  const [query, setQuery] = useState("");
  const [upstream, setUpstream] = useState("");
  const [caps, setCaps] = useState<Capability[]>([]);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(VIEWPORT);
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);

  // Catálogo vazio (primeira abertura): busca a fonte uma vez.
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current || models.state?.models.length) return;
    asked.current = true;
    void models.sync(false);
  }, [models]);

  // O stack do backend pode chegar depois do primeiro render.
  const backendStack = models.state?.stack;
  useEffect(() => {
    if (backendStack && backendStack.length > 0) setSelected(backendStack);
  }, [backendStack]);

  const capSet = useMemo(() => new Set(caps), [caps]);
  const filtered = useMemo(
    () =>
      filterStackCatalog(catalog, {
        query,
        upstream,
        capabilities: capSet,
      }),
    [catalog, query, upstream, capSet],
  );
  const providers = useMemo(() => upstreamOptions(catalog), [catalog]);
  // A lista encolhe em janelas baixas; medir evita cortar linha na dobra.
  useEffect(() => {
    const node = frame.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const height = entries[0]?.contentRect.height ?? VIEWPORT;
      setViewport(Math.max(MIN_VIEWPORT, Math.round(height)));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const window = virtualWindow(filtered.length, ROW_HEIGHT, viewport, scrollTop);
  const visible = filtered.slice(window.start, window.end);

  const byId = useMemo(() => {
    const map = new Map<string, CatalogModel>();
    for (const model of catalog) map.set(model.id, model);
    return map;
  }, [catalog]);

  const toggle = (id: string) => {
    setFailure(null);
    setSelected((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    );
  };

  const finish = async () => {
    if (selected.length === 0 || saving) return;
    setSaving(true);
    setFailure(null);
    const saved = await models.setStack(selected);
    if (!saved) {
      setSaving(false);
      setFailure(
        models.error ?? "Não foi possível salvar o stack. Tente novamente.",
      );
      return;
    }
    try {
      await onDone();
    } catch (reason) {
      setSaving(false);
      setFailure(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const loading = catalog.length === 0 && (models.syncing || !models.state);

  return (
    <div className="flex min-h-0 flex-col px-8 pb-6 pt-6">
      <h2 className="text-[20px] font-semibold tracking-[-0.015em] text-mist-100">
        Selecione seu stack de modelos.
      </h2>
      <p className="mt-1.5 max-w-[540px] text-[12.5px] leading-5 text-mist-400">
        Escolha os modelos que irão trabalhar com você no MicaHub. Só os
        escolhidos aparecem no seletor do chat; você pode mudar isso quando
        quiser, em Modelos.
      </p>

      {/* Selecionados */}
      <div className="mt-4 rounded-[10px] border border-white/[0.07] bg-ink-950/40 px-2.5 py-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] uppercase tracking-wide text-mist-500">
            No stack
          </span>
          <div className="flex items-center gap-2">
            <span className="text-[11px] tabular-nums text-accent/90">
              {selected.length}
            </span>
            {selected.length > 0 ? (
              <button
                type="button"
                onClick={() => setSelected([])}
                className="text-[10.5px] text-mist-500 transition-colors hover:text-mist-300"
              >
                limpar
              </button>
            ) : null}
          </div>
        </div>
        {selected.length === 0 ? (
          <p className="mt-1 text-[11px] text-mist-500">
            Nenhum modelo escolhido ainda.
          </p>
        ) : (
          <div className="mt-1.5 flex max-h-[62px] flex-wrap gap-1 overflow-y-auto">
            {selected.map((id) => {
              const model = byId.get(id);
              return (
                <span
                  key={id}
                  className="flex items-center gap-1 rounded-[7px] border border-accent/20 bg-accent/[0.07] py-0.5 pl-1.5 pr-1 text-[10.5px] text-mist-200"
                >
                  <span className="max-w-[180px] truncate">
                    {model?.name ?? id}
                  </span>
                  <button
                    type="button"
                    onClick={() => toggle(id)}
                    aria-label={`Remover ${model?.name ?? id}`}
                    className="flex h-4 w-4 items-center justify-center rounded text-mist-500 transition-colors hover:bg-white/[0.08] hover:text-mist-200"
                  >
                    <Icon name="close" size={9} />
                  </button>
                </span>
              );
            })}
          </div>
        )}
      </div>

      {/* Busca e filtros */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Icon
            name="search"
            size={12}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-mist-500"
          />
          <input
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setScrollTop(0);
              if (list.current) list.current.scrollTop = 0;
            }}
            placeholder="Buscar por nome, id ou provedor…"
            aria-label="Buscar modelos"
            className="h-8 w-full rounded-[9px] border border-white/[0.08] bg-ink-950/60 pl-7 pr-2 text-[11.5px] text-mist-100 outline-none transition-colors placeholder:text-mist-600 focus:border-accent/35"
          />
        </div>

        <select
          value={upstream}
          onChange={(event) => {
            setUpstream(event.target.value);
            setScrollTop(0);
          }}
          aria-label="Filtrar por provedor"
          className="h-8 max-w-[160px] rounded-[9px] border border-white/[0.08] bg-ink-950/60 px-1.5 text-[11px] text-mist-200 outline-none focus:border-accent/35"
        >
          <option value="">Todos os provedores</option>
          {providers.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>

        {CAPABILITIES.map((cap) => {
          const active = caps.includes(cap);
          return (
            <button
              key={cap}
              type="button"
              aria-pressed={active}
              onClick={() =>
                setCaps((current) =>
                  current.includes(cap)
                    ? current.filter((item) => item !== cap)
                    : [...current, cap],
                )
              }
              className={`h-8 rounded-[9px] border px-2 text-[10.5px] transition-colors ${
                active
                  ? "border-accent/35 bg-accent/[0.1] text-accent/90"
                  : "border-white/[0.08] text-mist-400 hover:border-white/[0.14] hover:text-mist-200"
              }`}
            >
              {CAPABILITY_LABELS[cap]}
            </button>
          );
        })}
      </div>

      {/* Lista virtualizada */}
      <div
        ref={frame}
        style={{ height: "min(296px, calc(100dvh - 380px))" }}
        className="mt-2.5 min-h-[168px] overflow-hidden rounded-[10px] border border-white/[0.07]"
      >
        {loading ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-mist-500">
            <Icon name="spinner" size={16} className="animate-spin-slow" />
            <span className="text-[11.5px]">Carregando catálogo…</span>
          </div>
        ) : models.error && catalog.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
            <Icon name="warning" size={15} className="text-amber-300/80" />
            <p className="text-[11.5px] leading-4 text-mist-400">
              {models.error}
            </p>
            <button
              type="button"
              onClick={() => void models.sync(true)}
              className="mt-1 rounded-[8px] border border-white/[0.1] px-2.5 py-1 text-[11px] text-mist-200 hover:bg-white/[0.05]"
            >
              Tentar de novo
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center">
            <p className="text-[11.5px] text-mist-300">
              Nenhum modelo com esses filtros.
            </p>
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setUpstream("");
                setCaps([]);
              }}
              className="text-[11px] text-accent/85 hover:underline"
            >
              Limpar busca e filtros
            </button>
          </div>
        ) : (
          <div
            ref={list}
            onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
            className="h-full overflow-y-auto"
            role="group"
            aria-label="Modelos disponíveis"
          >
            <div style={{ paddingTop: window.paddingTop }}>
              {visible.map((model) => (
                <ModelRow
                  key={model.id}
                  model={model}
                  selected={selected.includes(model.id)}
                  onToggle={() => toggle(model.id)}
                />
              ))}
            </div>
            <div style={{ height: window.paddingBottom }} aria-hidden />
          </div>
        )}
      </div>

      {failure ? (
        <p
          role="alert"
          className="mt-2.5 flex items-start gap-1.5 rounded-[9px] border border-red-400/25 bg-red-400/[0.06] px-2.5 py-2 text-[11.5px] leading-4 text-red-200/90"
        >
          <Icon name="warning" size={11} className="mt-[3px] shrink-0" />
          <span className="min-w-0 flex-1 break-words">{failure}</span>
        </p>
      ) : null}

      <div className="mt-3 flex items-center gap-3">
        <motion.button
          type="button"
          onClick={() => void finish()}
          disabled={selected.length === 0 || saving}
          whileTap={selected.length === 0 ? undefined : { scale: 0.99 }}
          transition={quick}
          className="flex h-9 items-center gap-2 rounded-[10px] bg-accent px-4 text-[12px] font-medium text-ink-950 transition-opacity disabled:cursor-default disabled:opacity-40"
        >
          {saving ? (
            <Icon name="spinner" size={12} className="animate-spin-slow" />
          ) : null}
          {saving ? "Salvando…" : "Concluir configuração"}
        </motion.button>
        <span className="text-[10.5px] text-mist-500">
          {selected.length === 0
            ? "Escolha ao menos um modelo para continuar."
            : `${filtered.length} de ${catalog.length} modelos na lista`}
        </span>
      </div>
    </div>
  );
}
