import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { popIn, quick } from "../lib/motion";
import { providerById } from "../lib/providers";
import type { ModelEntry, ModelInfo } from "../types";
import { Icon } from "./icons";

function formatContext(tokens: number | null) {
  if (typeof tokens !== "number" || tokens <= 0) return null;
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
  }
  return `${Math.round(tokens / 1000)}k`;
}

function formatPrice(cost: ModelInfo["cost"]) {
  if (!cost) return null;
  if (cost.input === 0 && cost.output === 0) return "sem custo";
  return `US$ ${cost.input.toFixed(2)}/${cost.output.toFixed(2)} Mtok`;
}

/** Papéis que o OMP atribui ao modelo (`default`, `smol`, `plan`, …). */
function RoleTags({ roles }: { roles: ModelEntry["roles"] }) {
  if (roles.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {roles.map((role) => (
        <span
          key={role.role}
          title={
            role.auto
              ? `${role.label}: preenchido automaticamente pelo OMP`
              : `${role.label}: papel atribuído no OMP`
          }
          className={`rounded px-1 py-px text-[9.5px] leading-3 ${
            role.auto
              ? "bg-white/[0.05] text-mist-500"
              : "bg-accent/[0.1] text-accent/85"
          }`}
        >
          {role.label}
        </span>
      ))}
    </span>
  );
}

function ModelRow({
  model,
  entry,
  selected,
  onSelect,
}: {
  model: ModelInfo;
  entry?: ModelEntry;
  selected: boolean;
  onSelect: () => void;
}) {
  const context = formatContext(model.contextWindow);
  const price = formatPrice(model.cost);
  // O provedor sai da linha de detalhes e vira selo: é o que distingue dois
  // modelos de mesmo nome com preços diferentes.
  const details = [context ? `${context} contexto` : null, price]
    .filter(Boolean)
    .join(" · ");
  const provider = providerById(model.provider)?.name ?? model.provider;
  const level = entry?.thinkingLevel;

  return (
    <button
      type="button"
      onClick={onSelect}
      className={`flex w-full items-start gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition-colors ${
        selected ? "bg-white/[0.06]" : "hover:bg-white/[0.04]"
      }`}
    >
      <span
        className={`mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full ${
          selected ? "bg-accent" : "bg-ink-500"
        }`}
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-xs text-mist-100">{model.name}</span>
          <span
            title={`Provedor: ${provider}`}
            className="shrink-0 rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-px text-[9.5px] leading-3 text-mist-300"
          >
            {provider}
          </span>
          {model.reasoning ? (
            <span className="shrink-0 rounded bg-accent/10 px-1.5 py-px text-[10px] text-accent/90">
              raciocínio
            </span>
          ) : null}
        </span>
        <span className="mt-0.5 block truncate text-[10.5px] text-mist-500">
          {details}
        </span>
        {entry && (entry.roles.length > 0 || level) ? (
          <span className="mt-1 flex flex-wrap items-center gap-1">
            <RoleTags roles={entry.roles} />
            {level ? (
              <span
                title={`Nível de raciocínio deste modelo: ${level}`}
                className="rounded bg-white/[0.05] px-1 py-px font-mono text-[9.5px] leading-3 text-mist-400"
              >
                {level}
              </span>
            ) : null}
          </span>
        ) : null}
      </span>
      {selected ? (
        <span className="mt-[3px] shrink-0 text-accent">
          <Icon name="check" size={12} strokeWidth={1.8} />
        </span>
      ) : null}
    </button>
  );
}

export function ModelPicker({
  models,
  catalog,
  roles,
  selected,
  disabled,
  onSelect,
  onAssignRole,
}: {
  models: ModelInfo[];
  /** Papéis e nível por modelo, como o OMP reporta. */
  catalog: ModelEntry[];
  /** Papel → `provider/modelo[:nível]`, como está na config do OMP. */
  roles: Record<string, string>;
  selected: string;
  disabled?: boolean;
  onSelect: (provider: string, modelId: string) => void;
  onAssignRole: (role: string, model: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // `models` lista modelos; `roles` lista papéis; um papel escolhido mostra
  // quais modelos podem preenchê-lo.
  const [view, setView] = useState<"models" | "roles">("models");
  const [roleTarget, setRoleTarget] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const current = models.find(
    (model) => `${model.provider}::${model.id}` === selected,
  );
  const entryFor = (model: ModelInfo) =>
    catalog.find(
      (entry) => entry.id === model.id && entry.provider === model.provider,
    );

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return models;
    return models.filter((model) =>
      `${model.name} ${model.id} ${model.provider}`
        .toLowerCase()
        .includes(needle),
    );
  }, [models, query]);

  // Papéis conhecidos: os que o OMP já atribuiu, os do catálogo e os base.
  const roleNames = useMemo(() => {
    const names = new Set<string>([
      "default",
      "smol",
      "slow",
      "plan",
      "vision",
    ]);
    for (const key of Object.keys(roles)) names.add(key);
    for (const entry of catalog) {
      for (const role of entry.roles) names.add(role.role);
    }
    return [...names];
  }, [catalog, roles]);

  const reasoning = filtered.filter((model) => model.reasoning);
  const standard = filtered.filter((model) => !model.reasoning);

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setView("models");
      setRoleTarget(null);
    }
  }, [open]);

  const pick = (model: ModelInfo) => {
    onSelect(model.provider, model.id);
    setOpen(false);
  };

  return (
    <div ref={rootRef} className="relative min-w-0">
      <motion.button
        type="button"
        onClick={() => setOpen((value) => !value)}
        disabled={disabled}
        title={current ? `${current.provider}/${current.id}` : "Modelo"}
        aria-expanded={open}
        whileHover={disabled ? undefined : { y: -1 }}
        whileTap={disabled ? undefined : { scale: 0.98 }}
        transition={quick}
        className={`flex h-7 w-full max-w-[190px] min-w-[92px] items-center gap-1.5 rounded-[10px] px-2 text-left transition-colors disabled:cursor-default disabled:opacity-50 ${
          open
            ? "bg-white/[0.07] text-mist-100"
            : "text-mist-300 hover:bg-white/[0.05] hover:text-mist-100"
        }`}
        >
        <span className="truncate text-2xs">{current?.name ?? "Modelo"}</span>
        <motion.span
          animate={{ rotate: open ? 180 : 0 }}
          transition={quick}
          className="flex shrink-0 text-mist-500"
        >
          <Icon name="chevron-down" size={11} />
        </motion.span>
      </motion.button>

      <AnimatePresence>
        {open ? (
        <motion.div
          variants={popIn}
          initial="hidden"
          animate="show"
          exit="exit"
          style={{ transformOrigin: "bottom left" }}
          className="absolute bottom-full left-0 z-30 mb-2 w-[330px] overflow-hidden rounded-card border border-white/[0.09] bg-ink-850 shadow-pop">
          <div className="flex items-center gap-2 border-b border-white/[0.06] px-3 py-2.5">
            <Icon name="search" size={12} className="shrink-0 text-mist-500" />
            <input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Buscar modelo…"
              className="w-full bg-transparent text-xs text-mist-100 outline-none placeholder:text-mist-500"
            />
          </div>

          {view === "roles" ? (
            <div className="max-h-[280px] overflow-y-auto p-1.5">
              {roleTarget ? (
                <>
                  <button
                    type="button"
                    onClick={() => setRoleTarget(null)}
                    className="mb-1 flex items-center gap-1 rounded-[8px] px-2 py-1 text-[10.5px] text-mist-500 transition-colors hover:bg-white/[0.04] hover:text-mist-200"
                  >
                    <Icon name="chevron-right" size={9} className="rotate-180" />
                    voltar
                  </button>
                  {models.map((model) => {
                    const value = `${model.provider}/${model.id}`;
                    const current = roles[roleTarget] ?? "";
                    const active = current === value || current.startsWith(`${value}:`);
                    return (
                      <button
                        key={value}
                        type="button"
                        onClick={() => {
                          onAssignRole(roleTarget, value);
                          setRoleTarget(null);
                        }}
                        className={`flex w-full items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-[11.5px] transition-colors ${
                          active
                            ? "bg-white/[0.06] text-mist-100"
                            : "text-mist-300 hover:bg-white/[0.04] hover:text-mist-100"
                        }`}
                      >
                        <span className="min-w-0 flex-1 truncate">
                          {model.name}
                        </span>
                        <span className="shrink-0 text-[9.5px] text-mist-500">
                          {providerById(model.provider)?.name ?? model.provider}
                        </span>
                        {active ? (
                          <Icon name="check" size={11} className="shrink-0 text-accent" />
                        ) : null}
                      </button>
                    );
                  })}
                </>
              ) : (
                <>
                  {roleNames.length === 0 ? (
                    <p className="px-2 py-4 text-[11.5px] leading-5 text-mist-500">
                      O OMP ainda não informou papéis. Inicie a sessão para
                      carregá-los.
                    </p>
                  ) : (
                    roleNames.map((role) => (
                      <button
                        key={role}
                        type="button"
                        onClick={() => setRoleTarget(role)}
                        className="flex w-full items-center gap-2 rounded-[8px] px-2 py-1.5 text-left transition-colors hover:bg-white/[0.04]"
                      >
                        <span className="w-[54px] shrink-0 text-[11px] font-medium text-mist-200">
                          {role}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-mist-500">
                          {roles[role] ?? "não atribuído"}
                        </span>
                        <Icon
                          name="chevron-right"
                          size={10}
                          className="shrink-0 text-mist-500"
                        />
                      </button>
                    ))
                  )}
                  <p className="mt-1 border-t border-white/[0.06] px-2 pt-1.5 text-[10px] leading-3.5 text-mist-500">
                    Papéis são lidos e gravados na config do OMP; a troca vale
                    ao reiniciar a sessão.
                  </p>
                </>
              )}
            </div>
          ) : (
          <div className="max-h-[280px] overflow-y-auto p-1.5">
            {filtered.length === 0 ? (
              <p className="px-2 py-4 text-[11.5px] leading-5 text-mist-500">
                {models.length === 0
                  ? "Nenhum modelo carregado. Inicie o OMP para buscar a lista."
                  : "Nenhum modelo encontrado para essa busca."}
              </p>
            ) : (
              <>
                {reasoning.length > 0 ? (
                  <>
                    <p className="px-2.5 pb-1 pt-1.5 text-[10.5px] font-medium uppercase tracking-[0.08em] text-mist-500">
                      Com raciocínio
                    </p>
                    {reasoning.map((model) => (
                      <ModelRow
                        key={`${model.provider}/${model.id}`}
                        model={model}
                        entry={entryFor(model)}
                        selected={
                          `${model.provider}::${model.id}` === selected
                        }
                        onSelect={() => pick(model)}
                      />
                    ))}
                  </>
                ) : null}
                {standard.length > 0 ? (
                  <>
                    <p className="px-2.5 pb-1 pt-2.5 text-[10.5px] font-medium uppercase tracking-[0.08em] text-mist-500">
                      Resposta direta
                    </p>
                    {standard.map((model) => (
                      <ModelRow
                        key={`${model.provider}/${model.id}`}
                        model={model}
                        entry={entryFor(model)}
                        selected={
                          `${model.provider}::${model.id}` === selected
                        }
                        onSelect={() => pick(model)}
                      />
                    ))}
                  </>
                ) : null}
              </>
            )}
          </div>
          )}

          <div className="flex items-center justify-between gap-3 border-t border-white/[0.06] px-3 py-2 text-[10.5px] text-mist-500">
            <button
              type="button"
              onClick={() => {
                setRoleTarget(null);
                setView(view === "models" ? "roles" : "models");
              }}
              className="flex items-center gap-1 rounded px-1 py-0.5 transition-colors hover:bg-white/[0.05] hover:text-mist-200"
            >
              <Icon name="layers" size={10} />
              {view === "models" ? "papéis" : "modelos"}
            </button>
            {current ? (
              <span className="truncate font-mono">{current.id}</span>
            ) : (
              <span>{models.length} modelos</span>
            )}
          </div>
        </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
