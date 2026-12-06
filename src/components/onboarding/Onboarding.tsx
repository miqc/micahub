import { AnimatePresence, motion } from "motion/react";
import { useEffect } from "react";
import type { ModelsController } from "../../hooks/useModels";
import type { OnboardingController } from "../../hooks/useOnboarding";
import { EASE, transition } from "../../lib/motion";
import type { OnboardingStep } from "../../lib/onboarding";
import { KeyStep } from "./KeyStep";
import { StackStep } from "./StackStep";
import { StepProgress, WelcomeStep } from "./WelcomeStep";

const ORDER: OnboardingStep[] = ["welcome", "key", "stack"];

/**
 * Onboarding de primeira inicialização.
 *
 * Camada independente sobre a interface: o novo chat continua atrás, escurecido
 * e desfocado, e o cartão troca de etapa no mesmo lugar. A altura acompanha o
 * conteúdo (`layout`), então a passagem de uma etapa para outra não dá salto.
 *
 * O fundo não recebe clique porque a camada cobre a janela inteira; o cartão é
 * um diálogo modal e o foco começa no primeiro controle da etapa.
 */
export function Onboarding({
  onboarding,
  models,
}: {
  onboarding: OnboardingController;
  models: ModelsController;
}) {
  const step = onboarding.step;

  // Trava a rolagem do fundo enquanto a experiência está aberta.
  useEffect(() => {
    if (!step) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [step]);

  const index = step ? ORDER.indexOf(step) : 0;

  return (
    <AnimatePresence>
      {step ? (
        <motion.div
          key="onboarding"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.24, ease: EASE } }}
          transition={{ duration: 0.3, ease: EASE }}
          className="fixed inset-0 z-[90] flex overflow-y-auto overscroll-contain p-6"
          role="dialog"
          aria-modal="true"
          aria-label="Configuração inicial do MicaHub"
        >
          {/* Fundo: o novo chat continua visível, escurecido e desfocado. */}
          <motion.div
            aria-hidden
            initial={{ backdropFilter: "blur(0px)" }}
            animate={{ backdropFilter: "blur(6px)" }}
            exit={{ backdropFilter: "blur(0px)" }}
            transition={{ duration: 0.4, ease: EASE }}
            className="absolute inset-0 bg-ink-950/72"
          />

          <motion.div
            layout
            initial={{ opacity: 0, scale: 0.975, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.985, y: 4 }}
            transition={{ ...transition, layout: { duration: 0.32, ease: EASE } }}
            className="relative m-auto w-full max-w-[760px] overflow-hidden rounded-[20px] border border-white/[0.09] bg-ink-900 shadow-[0_24px_80px_-24px_rgba(0,0,0,0.9)]"
          >
            <StepProgress index={index} total={ORDER.length} />

            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={step}
                initial={{ opacity: 0, x: 12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -10 }}
                transition={{ duration: 0.26, ease: EASE }}
              >
                {step === "welcome" ? (
                  <WelcomeStep onStart={() => onboarding.go("key")} />
                ) : step === "key" ? (
                  <KeyStep onConnected={() => onboarding.go("stack")} />
                ) : (
                  <StackStep models={models} onDone={onboarding.complete} />
                )}
              </motion.div>
            </AnimatePresence>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
