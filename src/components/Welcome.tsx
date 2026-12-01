import { motion } from "motion/react";
import type { ReactNode } from "react";
import { transition } from "../lib/motion";
import { WelcomeArt, WelcomeBackdrop } from "./illustrations";

export function Welcome({ children }: { children: ReactNode }) {
  return (
    <div className="relative min-h-0 flex-1 overflow-y-auto px-6">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <WelcomeBackdrop className="h-full w-full text-mist-300/40" />
      </motion.div>

      <div className="relative mx-auto flex min-h-full w-full max-w-[780px] flex-col items-center justify-center py-10">
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={transition}
          className="flex flex-col items-center text-center"
        >
          <WelcomeArt className="mb-7 h-[104px] w-[180px] animate-float text-mist-400" />
          <h1 className="text-[34px] font-semibold leading-[1.15] tracking-[-0.025em] text-mist-100 sm:text-[40px]">
            Olá, vamos construir algo!
          </h1>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ ...transition, delay: 0.05 }}
          className="mt-9 w-full"
        >
          {children}
        </motion.div>
      </div>
    </div>
  );
}
