import type { Transition, Variants } from "motion/react";

/**
 * Sistema de movimento do MicaHub.
 *
 * Uma curva, quatro durações. Tudo que entra/sai usa `fadeUp` ou `popIn`;
 * listas usam `stagger`. `MotionConfig reducedMotion="user"` (App) desliga
 * transform e layout quando o sistema pede menos movimento, e a opacidade
 * continua, então nenhum estado fica invisível.
 */
export const DURATION = {
  instant: 0.08,
  fast: 0.16,
  base: 0.24,
  slow: 0.36,
} as const;

/** Sai rápido, assenta devagar: a curva única do produto. */
export const EASE = [0.16, 1, 0.3, 1] as const;

export const transition: Transition = {
  duration: DURATION.base,
  ease: EASE,
};

export const quick: Transition = {
  duration: DURATION.fast,
  ease: EASE,
};

export const fadeIn: Variants = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition },
  exit: { opacity: 0, transition: quick },
};

export const fadeUp: Variants = {
  hidden: { opacity: 0, y: 6 },
  show: { opacity: 1, y: 0, transition },
  exit: { opacity: 0, y: -4, transition: quick },
};

/** Menus, popovers e cartões: leve escala evita o "salto" seco. */
export const popIn: Variants = {
  hidden: { opacity: 0, scale: 0.97, y: 4 },
  show: { opacity: 1, scale: 1, y: 0, transition },
  exit: { opacity: 0, scale: 0.985, y: 2, transition: quick },
};

export const slideFromRight: Variants = {
  hidden: { opacity: 0, x: 16 },
  show: { opacity: 1, x: 0, transition },
  exit: { opacity: 0, x: 12, transition: quick },
};

/**
 * Listas: o pai escalona os filhos por `custom` (índice), com teto para uma
 * lista longa não virar uma cascata demorada.
 */
export function staggerItem(index: number, step = 0.025, max = 0.16): Transition {
  return {
    ...transition,
    delay: Math.min(index * step, max),
  };
}

export const listContainer: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.025, delayChildren: 0.02 } },
};

export const listItem: Variants = {
  hidden: { opacity: 0, y: 5 },
  show: { opacity: 1, y: 0, transition },
};

/** Troca de conteúdo no mesmo espaço (dock ↔ painel, enviar ↔ parar). */
export const swap: Variants = {
  hidden: { opacity: 0, scale: 0.9 },
  show: { opacity: 1, scale: 1, transition: quick },
  exit: { opacity: 0, scale: 0.9, transition: { ...quick, duration: DURATION.instant } },
};

/** Expansão vertical (detalhes, raciocínio, lista de arquivos). */
export const collapse: Variants = {
  hidden: { height: 0, opacity: 0 },
  show: {
    height: "auto",
    opacity: 1,
    transition: { ...transition, opacity: { duration: DURATION.fast } },
  },
  exit: {
    height: 0,
    opacity: 0,
    transition: { ...quick, opacity: { duration: DURATION.instant } },
  },
};
