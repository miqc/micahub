import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { useProviders } from "../../hooks/useProviders";
import { fadeUp, transition } from "../../lib/motion";
import { PROVIDERS } from "../../lib/providers";
import { Icon } from "../icons";

/**
 * Conexão com a InferHub.
 *
 * A validação é a de verdade: `provider_connect` consulta a conta na API e só
 * grava a chave depois de a resposta confirmar. Nada aqui simula sucesso — se a
 * API recusar, a etapa não avança.
 */
export function KeyStep({ onConnected }: { onConnected: () => void }) {
  const provider = PROVIDERS[0];
  const { connect, loading, status } = useProviders(provider.id);
  const [draft, setDraft] = useState("");
  const [visible, setVisible] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  // Já configurada numa execução anterior: não pede de novo, só confirma.
  const already = status?.configured === true && !status.problem;

  useEffect(() => {
    input.current?.focus();
  }, []);

  const submit = async () => {
    const key = draft.trim();
    if (!key || loading) return;
    setFailure(null);
    try {
      await connect(key);
      // A chave some do estado assim que o backend confirma.
      setDraft("");
      setAccepted(true);
      window.setTimeout(onConnected, 620);
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : String(reason));
    }
  };

  return (
    <motion.div
      variants={fadeUp}
      initial="hidden"
      animate="show"
      className="px-8 pb-8 pt-6"
    >
      <h2 className="text-[20px] font-semibold tracking-[-0.015em] text-mist-100">
        Conecte sua inteligência.
      </h2>
      <p className="mt-1.5 max-w-[520px] text-[12.5px] leading-5 text-mist-400">
        Insira sua chave do InferHub para conectar o MicaHub aos modelos de
        inteligência artificial.
      </p>

      {already ? (
        <div className="mt-6 flex items-start gap-2 rounded-[10px] border border-accent/20 bg-accent/[0.06] px-3 py-2.5">
          <Icon name="check" size={13} className="mt-0.5 shrink-0 text-accent" />
          <div className="min-w-0 flex-1">
            <p className="text-[12px] text-mist-200">
              Sua chave já está configurada
              {status?.email ? ` (${status.email})` : ""}.
            </p>
            <button
              type="button"
              onClick={onConnected}
              className="mt-1 text-[11.5px] text-accent/90 underline-offset-2 hover:underline"
            >
              Continuar para os modelos
            </button>
          </div>
        </div>
      ) : (
        <>
          <label className="mt-6 block text-[10.5px] uppercase tracking-wide text-mist-500">
            Chave de API
          </label>
          <div className="relative mt-1.5">
            <input
              ref={input}
              type={visible ? "text" : "password"}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void submit();
              }}
              placeholder={provider.keyHint}
              autoComplete="off"
              spellCheck={false}
              aria-label="Chave de API do InferHub"
              aria-invalid={failure ? true : undefined}
              className={`h-10 w-full rounded-[10px] border bg-ink-950/60 pl-3 pr-10 font-mono text-[12px] text-mist-100 outline-none transition-colors placeholder:text-mist-600 ${
                failure
                  ? "border-red-400/40 focus:border-red-400/60"
                  : "border-white/[0.09] focus:border-accent/40"
              }`}
            />
            <button
              type="button"
              onClick={() => setVisible((value) => !value)}
              aria-label={visible ? "Ocultar chave" : "Mostrar chave"}
              title={visible ? "Ocultar chave" : "Mostrar chave"}
              className="absolute right-1 top-1 flex h-8 w-8 items-center justify-center rounded-[8px] text-mist-500 transition-colors hover:bg-white/[0.05] hover:text-mist-200"
            >
              <Icon name={visible ? "eye-off" : "eye"} size={14} />
            </button>
          </div>

          <p className="mt-1.5 text-[10.5px] text-mist-500">
            {provider.keyLocation}. A chave fica só neste computador.
          </p>

          {failure ? (
            <p
              role="alert"
              className="mt-3 flex items-start gap-1.5 rounded-[9px] border border-red-400/25 bg-red-400/[0.06] px-2.5 py-2 text-[11.5px] leading-4 text-red-200/90"
            >
              <Icon name="warning" size={11} className="mt-[3px] shrink-0" />
              <span className="min-w-0 flex-1 break-words">{failure}</span>
            </p>
          ) : null}

          <div className="mt-6 flex items-center gap-3">
            <button
              type="button"
              onClick={() => void submit()}
              disabled={!draft.trim() || loading || accepted}
              className="flex h-9 items-center gap-2 rounded-[10px] bg-accent px-4 text-[12px] font-medium text-ink-950 transition-all disabled:cursor-default disabled:opacity-40"
            >
              {loading || accepted ? (
                <Icon name="spinner" size={12} className="animate-spin-slow" />
              ) : null}
              {accepted
                ? "Conectado"
                : loading
                  ? "Validando chave…"
                  : "Continuar"}
            </button>
            {accepted ? (
              <motion.span
                initial={{ opacity: 0, x: -4 }}
                animate={{ opacity: 1, x: 0 }}
                transition={transition}
                className="flex items-center gap-1.5 text-[11.5px] text-accent/90"
              >
                <Icon name="check" size={12} />
                {status?.email ?? "Conta confirmada"}
              </motion.span>
            ) : null}
          </div>
        </>
      )}
    </motion.div>
  );
}
