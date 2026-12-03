import { motion } from "motion/react";
import { useState } from "react";
import { fadeIn, quick } from "../lib/motion";
import { useProviders } from "../hooks/useProviders";
import { inTauri } from "../hooks/useOmpSession";
import { Icon } from "./icons";
import { InferHubUsage, MissingKeyNotice } from "./InferHubUsage";

/**
 * Painel de uso da conta no InferHub.
 *
 * Não há dados locais aqui: o número vem da API de gestão do provedor. Sem
 * chave configurada, a tela mostra só o caminho para configurá-la.
 */
export function UsagePanel({
  onClose,
  onOpenSettings,
}: {
  onClose: () => void;
  onOpenSettings: () => void;
}) {
  // A API do InferHub tem recortes próprios (`today`, `7d`…).
  const [range, setRange] = useState<string>("30d");
  const provider = useProviders("inferhub");
  const configured = provider.status?.configured === true;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-ink-950">
      <div className="mx-auto w-full max-w-[880px] px-6 py-5">
        <motion.header
          variants={fadeIn}
          initial="hidden"
          animate="show"
          className="flex items-start gap-3"
        >
          <div className="min-w-0 flex-1">
            <h1 className="text-[15px] font-medium text-mist-100">Uso</h1>
            <p className="mt-0.5 text-[11.5px] text-mist-500">
              Consumo e custo da sua conta no InferHub, pela API do provedor.
            </p>
          </div>
          {configured ? (
            <button
              type="button"
              onClick={() => void provider.refresh()}
              aria-label="Atualizar uso"
              title="Atualizar"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-mist-400 transition-colors hover:bg-white/[0.06] hover:text-mist-100"
            >
              <Icon
                name="refresh"
                size={12}
                className={provider.loading ? "animate-spin-slow" : undefined}
              />
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar painel de uso"
            title="Voltar para a conversa"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-mist-400 transition-colors hover:bg-white/[0.06] hover:text-mist-100"
          >
            <Icon name="close" size={12} />
          </button>
        </motion.header>

        {!inTauri ? (
          <p className="mt-6 flex items-center gap-2 text-[11.5px] text-mist-500">
            <Icon name="warning" size={12} />
            O uso é consultado pelo app desktop.
          </p>
        ) : null}

        {/* A chave existe mas a API recusou: o aviso acompanha o painel. */}
        {configured && provider.status?.problem ? (
          <p className="mt-3 flex items-start gap-1.5 rounded-card border border-amber-400/25 bg-amber-400/[0.06] px-3 py-2 text-[11.5px] leading-4 text-amber-200/90">
            <Icon name="warning" size={11} className="mt-[3px] shrink-0" />
            <span className="min-w-0 flex-1 break-words">
              {provider.status.problem}
            </span>
            <button
              type="button"
              onClick={onOpenSettings}
              className="shrink-0 rounded border border-white/[0.12] px-1.5 py-0.5 text-[10.5px] text-mist-200 hover:bg-white/[0.06]"
            >
              Configurações
            </button>
          </p>
        ) : null}

        {inTauri && provider.status === null && provider.loading ? (
          <p className="mt-6 flex items-center gap-2 text-[11.5px] text-mist-500">
            <Icon name="spinner" size={12} className="animate-spin-slow" />
            Verificando a chave configurada…
          </p>
        ) : null}

        {inTauri && provider.status && !configured ? (
          <MissingKeyNotice onConfigure={onOpenSettings} />
        ) : null}

        {inTauri && configured && provider.status ? (
          <InferHubUsage
            range={range}
            onRange={setRange}
            status={provider.status}
          />
        ) : null}

        {configured ? (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={quick}
            className="mt-5 flex items-center gap-2 border-t border-white/[0.05] pt-3 text-[10.5px] text-mist-500"
          >
            <Icon name="settings" size={10} />
            <span className="min-w-0 flex-1">
              Chave de API e outros provedores ficam em Configurações.
            </span>
            <button
              type="button"
              onClick={onOpenSettings}
              className="shrink-0 rounded border border-white/[0.1] px-1.5 py-0.5 text-[10.5px] text-mist-300 transition-colors hover:border-white/[0.18] hover:bg-white/[0.05] hover:text-mist-100"
            >
              Abrir
            </button>
          </motion.div>
        ) : null}
      </div>
    </div>
  );
}
