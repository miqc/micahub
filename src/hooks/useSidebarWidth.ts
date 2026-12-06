import { useCallback, useEffect, useMemo, useState } from "react";
import {
  clampSidebarWidth,
  readSidebarWidth,
  SIDEBAR_KEY,
} from "../lib/sidebar";

/**
 * Largura da barra lateral do histórico, ajustável pelo usuário.
 *
 * Duas coisas distintas:
 * - **preferência**: o que o usuário escolheu, guardada em `localStorage`;
 * - **largura efetiva**: a preferência limitada pela janela atual.
 *
 * Estreitar a janela reduz a largura sem apagar a escolha; ao alargar de
 * volta, a preferência retorna sozinha. Arrastar grava a preferência (já
 * limitada ao que é possível naquele momento).
 */
export function useSidebarWidth() {
  const [preferred, setPreferred] = useState(() => {
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(SIDEBAR_KEY);
    } catch {
      // Sem armazenamento: a largura vale só nesta execução.
    }
    const viewport = typeof window === "undefined" ? 1440 : window.innerWidth;
    return clampSidebarWidth(readSidebarWidth(stored), viewport);
  });
  const [viewport, setViewport] = useState(() =>
    typeof window === "undefined" ? 1440 : window.innerWidth,
  );

  const setWidth = useCallback(
    (next: number) => {
      const value = clampSidebarWidth(next, window.innerWidth);
      setPreferred(value);
      try {
        localStorage.setItem(SIDEBAR_KEY, String(value));
      } catch {
        // Sem armazenamento: a escolha vale só nesta execução.
      }
    },
    [],
  );

  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // A preferência é a fonte da verdade; a janela só limita a exibição.
  const width = useMemo(
    () => clampSidebarWidth(preferred, viewport),
    [preferred, viewport],
  );

  return { width, setWidth };
}
