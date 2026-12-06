import { motion } from "motion/react";
import { EASE, transition } from "../../lib/motion";
import { Icon } from "../icons";

/**
 * Boas-vindas: a primeira coisa que o usuário vê.
 *
 * A entrada é em cascata (logo, título, texto, botão) para a tela "montar" na
 * frente dele, em vez de aparecer pronta. Sem exageros: só opacidade e alguns
 * pixels de deslocamento.
 */
export function WelcomeStep({ onStart }: { onStart: () => void }) {
  const item = (index: number) => ({
    initial: { opacity: 0, y: 8 },
    animate: { opacity: 1, y: 0 },
    transition: { ...transition, delay: 0.06 + index * 0.07 },
  });

  return (
    <div className="flex flex-col items-center px-8 pb-8 pt-10 text-center">
      <motion.div {...item(0)} className="relative">
        <span
          aria-hidden
          className="absolute -inset-6 rounded-full bg-accent/[0.06] blur-2xl"
        />
        <img
          src="/logo-micahub.png"
          alt=""
          width={76}
          height={51}
          draggable={false}
          className="relative select-none object-contain"
        />
      </motion.div>

      <motion.h1
        {...item(1)}
        className="mt-6 text-[26px] font-semibold leading-[1.15] tracking-[-0.02em] text-mist-100"
      >
        Bem-vindo ao MicaHub.
      </motion.h1>

      <motion.p
        {...item(2)}
        className="mt-2 text-[14px] text-mist-300"
      >
        Seu próximo espaço de criação começa aqui.
      </motion.p>

      <motion.p
        {...item(3)}
        className="mt-4 max-w-[420px] text-[12px] leading-5 text-mist-500"
      >
        Um estúdio para conversar com um agente de código: ele escreve os
        arquivos, você acompanha o que acontece e vê o resultado renderizado ao
        lado da conversa. Cada conversa tem o próprio espaço de trabalho.
      </motion.p>

      <motion.div {...item(4)} className="mt-8">
        <button
          type="button"
          onClick={onStart}
          autoFocus
          className="flex h-10 items-center gap-2 rounded-[10px] bg-accent px-5 text-[12.5px] font-medium text-ink-950 transition-transform hover:brightness-105 active:scale-[0.99]"
        >
          Vamos começar
          <Icon name="chevron-right" size={13} />
        </button>
      </motion.div>

      <motion.p {...item(5)} className="mt-4 text-[10.5px] text-mist-500">
        Três passos rápidos. Nada é enviado para fora do seu computador além da
        própria chave, usada para falar com a InferHub.
      </motion.p>
    </div>
  );
}

/** Barra de progresso discreta no topo do cartão. */
export function StepProgress({ index, total }: { index: number; total: number }) {
  return (
    <div className="flex items-center gap-1.5 px-6 pt-5" aria-hidden>
      {Array.from({ length: total }, (_, item) => (
        <motion.span
          key={item}
          animate={{
            opacity: item <= index ? 1 : 0.28,
            scaleX: item === index ? 1 : 0.72,
          }}
          transition={{ duration: 0.3, ease: EASE }}
          className="h-[2px] flex-1 origin-left rounded-full bg-accent"
        />
      ))}
    </div>
  );
}
