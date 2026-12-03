import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ModelDaily } from "../types";
import { inTauri } from "./useOmpSession";

/**
 * Custo de hoje do modelo em uso.
 *
 * Recarrega a cada turno encerrado (`turnCount`): o que o agente acabou de
 * gastar já está contabilizado na API do provedor. Sem chave configurada o
 * backend devolve `null` e nada é mostrado.
 */
export function useModelCost(model: string | null, turnCount: number) {
  const [cost, setCost] = useState<ModelDaily | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!inTauri || !model) {
      setCost(null);
      return;
    }
    setLoading(true);
    try {
      const next = await invoke<ModelDaily | null>("inferhub_model_today", {
        model,
        tzOffsetMin: -new Date().getTimezoneOffset(),
      });
      setCost(next);
    } catch {
      // Custo é informativo: falha de rede não pode virar erro na conversa.
      setCost(null);
    } finally {
      setLoading(false);
    }
  }, [model]);

  useEffect(() => {
    void load();
  }, [load, turnCount]);

  return { cost, loading, reload: load };
}
