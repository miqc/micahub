import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { initialStep, type OnboardingStep } from "../lib/onboarding";
import type { OnboardingState } from "../types";
import { inTauri } from "./useOmpSession";

/**
 * Estado da configuração inicial.
 *
 * O backend decide o que falta (chave, stack, marco de conclusão); este hook
 * guarda a etapa corrente da experiência. `null` = nada a mostrar: ou já foi
 * concluída, ou o usuário fechou nesta sessão.
 */
export type OnboardingController = {
  /** Etapa corrente; `null` quando a experiência não deve aparecer. */
  step: OnboardingStep | null;
  /** Fatos usados para decidir a etapa (para telas de retomada). */
  state: OnboardingState | null;
  /** Foi dispensado sem concluir (ex.: o usuário decidiu depois). */
  dismissed: boolean;
  go: (step: OnboardingStep) => void;
  dismiss: () => void;
  /** Fecha a experiência depois de salvar chave e stack. */
  complete: () => Promise<void>;
  /** Relê o backend — usado quando a configuração muda fora daqui. */
  refresh: () => Promise<void>;
};

export function useOnboarding(): OnboardingController {
  const [state, setState] = useState<OnboardingState | null>(null);
  const [step, setStep] = useState<OnboardingStep | null>(null);
  const [dismissed, setDismissed] = useState(false);
  // A primeira leitura define a etapa; leituras seguintes não reabrem a
  // experiência no meio de um ajuste feito nas configurações.
  const decided = useRef(false);

  const refresh = useCallback(async () => {
    if (!inTauri) return;
    try {
      const next = await invoke<OnboardingState>("onboarding_state");
      setState(next);
      if (!decided.current) {
        decided.current = true;
        setStep(initialStep(next));
      }
    } catch {
      // Sem backend não há configuração a fazer: a interface segue normal.
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const go = useCallback((next: OnboardingStep) => setStep(next), []);

  const dismiss = useCallback(() => {
    setDismissed(true);
    setStep(null);
  }, []);

  const complete = useCallback(async () => {
    if (!inTauri) {
      setStep(null);
      return;
    }
    const next = await invoke<OnboardingState>("onboarding_complete");
    setState(next);
    setStep(null);
  }, []);

  return { step, state, dismissed, go, dismiss, complete, refresh };
}
