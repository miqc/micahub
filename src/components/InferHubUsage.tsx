import { motion } from "motion/react";
import { formatCost, formatTokens, share } from "../lib/usage";
import { quick } from "../lib/motion";
import { useInferHubUsage } from "../hooks/useInferHubUsage";
import type { InferHubUsageRow, ProviderStatus } from "../types";
import { Icon } from "./icons";

/** Recortes aceitos pela API do InferHub. */
export const INFERHUB_RANGES = [
  { range: "today", label: "Hoje" },
  { range: "7d", label: "7 dias" },
  { range: "30d", label: "30 dias" },
  { range: "90d", label: "90 dias" },
  { range: "all", label: "Tudo" },
] as const;

function Stat({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: "accent";
}) {
  return (
    <div className="min-w-0 rounded-card border border-white/[0.06] bg-ink-900 px-3.5 py-3">
      <p className="text-[9.5px] font-medium uppercase tracking-[0.12em] text-mist-500">
        {label}
      </p>
      <p
        className={`mt-1 truncate text-[20px] leading-6 font-medium tabular-nums ${
          tone === "accent" ? "text-accent" : "text-mist-100"
        }`}
      >
        {value}
      </p>
      {hint ? (
        <p className="mt-0.5 truncate text-[10.5px] text-mist-500">{hint}</p>
      ) : null}
    </div>
  );
}

function Row({
  row,
  total,
}: {
  row: InferHubUsageRow;
  total: number;
}) {
  const portion = share(row.cost, total);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_58px_74px_74px_74px_74px] items-center gap-2.5 border-t border-white/[0.05] px-3.5 py-2.5 transition-colors hover:bg-white/[0.02]">
      <div className="min-w-0">
        <span
          className="block truncate text-[11.5px] font-medium text-mist-100"
          title={row.key}
        >
          {row.label}
        </span>
        <div className="mt-1 flex items-center gap-1.5">
          <span className="h-[2px] w-24 overflow-hidden rounded-full bg-white/[0.06]">
            <span
              className="block h-full rounded-full bg-accent/60"
              style={{ width: `${portion * 100}%` }}
            />
          </span>
          <span className="tabular-nums text-[9.5px] text-mist-500">
            {(portion * 100).toLocaleString("pt-BR", {
              maximumFractionDigits: 1,
            })}
            %
          </span>
        </div>
      </div>
      <span className="text-right text-[11px] tabular-nums text-mist-300">
        {row.requests.toLocaleString("pt-BR")}
      </span>
      <span className="text-right text-[11px] tabular-nums text-mist-300">
        {formatTokens(row.inputTokens)}
      </span>
      <span className="text-right text-[11px] tabular-nums text-mist-300">
        {formatTokens(row.outputTokens)}
      </span>
      <span className="text-right text-[11px] tabular-nums text-mist-100">
        {formatCost(row.cost)}
      </span>
      <span className="text-right text-[11px] tabular-nums text-accent/80">
        {formatCost(row.saved)}
      </span>
    </div>
  );
}

/** Mensagem única quando ainda não há chave de API configurada. */
export function MissingKeyNotice({ onConfigure }: { onConfigure: () => void }) {
  return (
    <motion.section
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={quick}
      className="mt-4 rounded-card border border-white/[0.07] bg-ink-900 px-4 py-4"
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[8px] border border-amber-400/25 bg-amber-400/[0.08] text-amber-300/90">
          <Icon name="warning" size={12} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[12.5px] font-medium text-mist-100">
            Configure uma chave de API primeiro
          </h2>
          <p className="mt-1 text-[11.5px] leading-5 text-mist-400">
            O painel mostra o consumo da sua conta no InferHub, e para consultar
            a API é preciso informar a chave de API dela. Você faz isso uma vez,
            em Configurações.
          </p>
          <button
            type="button"
            onClick={onConfigure}
            className="mt-2.5 flex items-center gap-1.5 rounded-[9px] bg-accent px-3 py-1.5 text-[11.5px] font-medium text-ink-950 transition-opacity hover:opacity-90"
          >
            <Icon name="settings" size={11} />
            Abrir Configurações
          </button>
        </div>
      </div>
    </motion.section>
  );
}

export function InferHubUsage({
  range,
  onRange,
  status,
}: {
  range: string;
  onRange: (range: string) => void;
  status: ProviderStatus;
}) {
  const { report, loading, error, reload } = useInferHubUsage(range, true);
  const total = report?.total;
  const models = report?.models ?? [];
  const providers = report?.providers ?? [];

  return (
    <div>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-mist-500">
        <span className="flex items-center gap-1.5 text-mist-300">
          <span className="h-1.5 w-1.5 rounded-full bg-accent" />
          {status.email ?? "conta conectada"}
        </span>
        {status.balance ? (
          <span className="tabular-nums">
            saldo {formatCost(Number(status.balance))}
          </span>
        ) : null}
        {loading ? (
          <span className="flex items-center gap-1">
            <Icon name="spinner" size={9} className="animate-spin-slow" />
            atualizando
          </span>
        ) : null}
      </div>

      <div className="mt-3 inline-flex flex-wrap rounded-[10px] border border-white/[0.07] bg-ink-900 p-0.5">
        {INFERHUB_RANGES.map((option) => {
          const active = option.range === range;
          return (
            <button
              key={option.range}
              type="button"
              onClick={() => onRange(option.range)}
              aria-pressed={active}
              className={`relative rounded-[8px] px-2.5 py-1 text-[11px] transition-colors ${
                active ? "text-ink-950" : "text-mist-400 hover:text-mist-200"
              }`}
            >
              {active ? (
                <motion.span
                  layoutId="hub-range"
                  transition={quick}
                  className="absolute inset-0 rounded-[8px] bg-accent/85"
                />
              ) : null}
              <span className="relative">{option.label}</span>
            </button>
          );
        })}
      </div>

      {error ? (
        <p className="mt-3 flex items-start gap-1.5 rounded-card border border-red-400/20 bg-red-400/[0.06] px-3 py-2 text-[11.5px] leading-4 text-red-200/90">
          <Icon name="warning" size={11} className="mt-[3px] shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
          <button
            type="button"
            onClick={() => void reload()}
            className="ml-auto shrink-0 rounded border border-white/[0.12] px-1.5 py-0.5 text-[10.5px] text-mist-200 hover:bg-white/[0.06]"
          >
            tentar de novo
          </button>
        </p>
      ) : null}

      {report ? (
        <>
          <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <Stat
              label="Custo no período"
              value={formatCost(total?.cost ?? 0)}
              hint={`${(total?.requests ?? 0).toLocaleString("pt-BR")} requisições`}
            />
            <Stat
              label="Tokens"
              value={formatTokens(
                (total?.inputTokens ?? 0) + (total?.outputTokens ?? 0),
              )}
              hint={`${formatTokens(total?.inputTokens ?? 0)} entrada · ${formatTokens(
                total?.outputTokens ?? 0,
              )} saída`}
            />
            <Stat
              label="Economia"
              value={formatCost(total?.saved ?? 0)}
              hint="vs. preço oficial"
              tone="accent"
            />
            <Stat
              label="Saldo"
              value={formatCost(Number(report.account.balance))}
              hint={
                Number(report.account.publisherEarnings) > 0
                  ? `${formatCost(Number(report.account.publisherEarnings))} publicando`
                  : "USDC disponível"
              }
            />
          </div>

          <section className="mt-3 overflow-hidden rounded-card border border-white/[0.06] bg-ink-900">
            <div className="flex items-center justify-between px-3.5 py-2.5">
              <h3 className="text-[11px] font-medium text-mist-200">
                Uso por modelo
              </h3>
              <span className="text-[10px] text-mist-500">
                {models.length} {models.length === 1 ? "modelo" : "modelos"}
              </span>
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_58px_74px_74px_74px_74px] gap-2.5 border-t border-white/[0.05] bg-white/[0.015] px-3.5 py-1.5 text-[9px] uppercase tracking-[0.1em] text-mist-500">
              <span>Modelo</span>
              <span className="text-right">Req.</span>
              <span className="text-right">Entrada</span>
              <span className="text-right">Saída</span>
              <span className="text-right">Custo</span>
              <span className="text-right">Economia</span>
            </div>
            {models.length === 0 ? (
              <p className="px-3.5 py-6 text-center text-[11.5px] text-mist-500">
                Nenhum consumo no período.
              </p>
            ) : (
              models.map((row) => (
                <Row
                  key={`${row.key}-${row.label}`}
                  row={row}
                  total={total?.cost ?? 0}
                />
              ))
            )}
          </section>

          {providers.length > 1 ? (
            <section className="mt-3 rounded-card border border-white/[0.06] bg-ink-900 px-3.5 py-3">
              <h3 className="text-[11px] font-medium text-mist-200">
                Por provedor
              </h3>
              <div className="mt-2 space-y-2">
                {providers.map((row) => {
                  const portion = share(row.cost, total?.cost ?? 0);
                  return (
                    <div key={row.key} className="flex items-center gap-2">
                      <span className="w-28 shrink-0 truncate text-[11px] text-mist-300">
                        {row.label}
                      </span>
                      <span className="h-[3px] min-w-0 flex-1 overflow-hidden rounded-full bg-white/[0.06]">
                        <span
                          className="block h-full rounded-full bg-accent/55"
                          style={{ width: `${portion * 100}%` }}
                        />
                      </span>
                      <span className="w-16 shrink-0 text-right text-[10.5px] tabular-nums text-mist-400">
                        {formatCost(row.cost)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}

          <p className="mt-3 flex items-start gap-1.5 text-[10.5px] leading-4 text-mist-500">
            <Icon name="dot" size={8} className="mt-[5px] shrink-0" />
            Dados da API de gestão do InferHub
            {report.from
              ? ` · desde ${new Date(report.from).toLocaleDateString("pt-BR")}`
              : ""}
            . Economia é a diferença entre o preço oficial dos tokens e o
            cobrado.
          </p>
        </>
      ) : null}
    </div>
  );
}
