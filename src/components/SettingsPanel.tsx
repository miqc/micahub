import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { fadeIn, fadeUp, quick } from "../lib/motion";
import { PROVIDERS, type ProviderInfo } from "../lib/providers";
import { useProviders } from "../hooks/useProviders";
import { inTauri } from "../hooks/useOmpSession";
import { formatCost } from "../lib/usage";
import { Icon } from "./icons";

/**
 * Cartão de um provedor: chave de API e situação da conta.
 *
 * A chave digitada não fica em estado global e some do campo assim que o
 * backend confirma — depois disso a tela só conhece e-mail e saldo.
 */
function ProviderCard({ provider }: { provider: ProviderInfo }) {
  const state = useProviders(provider.id);
  const [draft, setDraft] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

  const status = state.status;
  const configured = status?.configured === true;
  const showField = !configured || editing;

  const submit = async () => {
    setFailure(null);
    try {
      await state.connect(draft.trim());
      setDraft("");
      setEditing(false);
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : String(reason));
    }
  };

  return (
    <section className="rounded-card border border-white/[0.07] bg-ink-900 p-3.5">
      <div className="flex items-start gap-2.5">
        <span
          className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[9px] border ${
            configured
              ? "border-accent/25 bg-accent/[0.08] text-accent"
              : "border-white/[0.08] bg-white/[0.03] text-mist-400"
          }`}
        >
          <Icon name="bolt" size={13} />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="text-[12.5px] font-medium text-mist-100">
              {provider.name}
            </h3>
            {!provider.available ? (
              <span className="rounded bg-white/[0.05] px-1 py-px text-[9px] uppercase tracking-wide text-mist-500">
                em breve
              </span>
            ) : configured ? (
              <span className="flex items-center gap-1 rounded bg-accent/[0.1] px-1.5 py-px text-[9.5px] text-accent/90">
                <span className="h-1 w-1 rounded-full bg-accent" />
                configurado
              </span>
            ) : (
              <span className="rounded bg-white/[0.05] px-1.5 py-px text-[9.5px] text-mist-500">
                sem chave
              </span>
            )}
          </div>

          <p className="mt-0.5 text-[11px] leading-4 text-mist-500">
            {provider.description}
          </p>

          {/* Situação da conta conectada. */}
          {configured && status ? (
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-mist-400">
              {status.email ? <span>{status.email}</span> : null}
              {status.balance ? (
                <span className="tabular-nums">
                  saldo {formatCost(Number(status.balance))}
                </span>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  setEditing((value) => !value);
                  setFailure(null);
                }}
                className="text-[10.5px] text-mist-500 underline decoration-white/15 underline-offset-2 transition-colors hover:text-mist-300"
              >
                {editing ? "cancelar" : "trocar chave"}
              </button>
              <button
                type="button"
                onClick={() => void state.disconnect()}
                disabled={state.loading}
                className="text-[10.5px] text-mist-500 underline decoration-white/15 underline-offset-2 transition-colors hover:text-red-300/80 disabled:opacity-40"
              >
                remover
              </button>
            </div>
          ) : null}

          {/* Aviso de chave gravada que a API recusou. */}
          {configured && status?.problem ? (
            <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-4 text-amber-200/90">
              <Icon name="warning" size={11} className="mt-[3px] shrink-0" />
              <span className="min-w-0 break-words">{status.problem}</span>
            </p>
          ) : null}

          {/* Campo da chave: só aparece quando falta configurar. */}
          <AnimatePresence initial={false}>
            {showField && provider.available ? (
              <motion.div
                key="field"
                variants={fadeUp}
                initial="hidden"
                animate="show"
                exit="exit"
                className="overflow-hidden"
              >
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <input
                    type="password"
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && draft.trim() && !state.loading) {
                        void submit();
                      }
                    }}
                    placeholder={provider.keyHint}
                    aria-label={`Chave de API do ${provider.name}`}
                    spellCheck={false}
                    autoComplete="off"
                    className="min-w-0 flex-1 rounded-[9px] border border-white/[0.09] bg-ink-950 px-2.5 py-1.5 font-mono text-[11.5px] text-mist-100 outline-none transition-colors placeholder:text-mist-500 focus:border-accent/40"
                  />
                  <button
                    type="button"
                    onClick={() => void submit()}
                    disabled={!draft.trim() || state.loading || !inTauri}
                    className="flex items-center gap-1.5 rounded-[9px] bg-accent px-3 py-1.5 text-[11.5px] font-medium text-ink-950 transition-opacity hover:opacity-90 disabled:opacity-40"
                  >
                    {state.loading ? (
                      <Icon name="spinner" size={11} className="animate-spin-slow" />
                    ) : null}
                    {configured ? "Salvar" : "Conectar"}
                  </button>
                </div>

                <p className="mt-1.5 text-[10.5px] leading-4 text-mist-500">
                  Crie a chave em{" "}
                  <span className="text-mist-400">{provider.keyLocation}</span> e
                  cole aqui. Ela fica só neste computador.
                </p>

                {failure ?? state.error ? (
                  <p className="mt-1.5 flex items-start gap-1.5 text-[11px] leading-4 text-amber-200/90">
                    <Icon
                      name="warning"
                      size={11}
                      className="mt-[3px] shrink-0"
                    />
                    <span className="min-w-0 break-words">
                      {failure ?? state.error}
                    </span>
                  </p>
                ) : null}
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      </div>
    </section>
  );
}

export function SettingsPanel({ onClose }: { onClose: () => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-ink-950">
      <div className="mx-auto w-full max-w-[720px] px-6 py-5">
        <motion.header
          variants={fadeIn}
          initial="hidden"
          animate="show"
          className="flex items-start gap-3"
        >
          <div className="min-w-0 flex-1">
            <h1 className="text-[15px] font-medium text-mist-100">
              Configurações
            </h1>
            <p className="mt-0.5 text-[11.5px] text-mist-500">
              Chaves de API dos provedores que alimentam o painel de uso.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar configurações"
            title="Voltar para a conversa"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-mist-400 transition-colors hover:bg-white/[0.06] hover:text-mist-100"
          >
            <Icon name="close" size={12} />
          </button>
        </motion.header>

        <div className="mt-4 flex items-center gap-2">
          <h2 className="text-[11px] font-medium uppercase tracking-[0.1em] text-mist-400">
            Provedores
          </h2>
          <span className="h-px min-w-0 flex-1 bg-white/[0.06]" />
          <span className="text-[10px] text-mist-500">
            {PROVIDERS.length} disponível
          </span>
        </div>

        <div className="mt-2.5 space-y-2.5">
          {PROVIDERS.map((provider) => (
            <ProviderCard key={provider.id} provider={provider} />
          ))}
        </div>

        <motion.p
          variants={fadeIn}
          initial="hidden"
          animate="show"
          transition={quick}
          className="mt-4 flex items-start gap-1.5 text-[10.5px] leading-4 text-mist-500"
        >
          <Icon name="dot" size={8} className="mt-[5px] shrink-0" />
          Outros provedores entram na mesma lista. As chaves são gravadas na
          pasta de configuração do MicaHub e nunca são exibidas de volta.
        </motion.p>
      </div>
    </div>
  );
}
