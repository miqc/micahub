import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { InferHubReport } from "../types";
import { inTauri } from "./useOmpSession";

/**
 * Consumo da conta do InferHub no recorte escolhido.
 *
 * `enabled` só é verdadeiro com chave configurada: sem chave o backend
 * responderia erro e a tela já mostra a orientação de configuração.
 */
export function useInferHubUsage(range: string, enabled: boolean) {
  const [report, setReport] = useState<InferHubReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!inTauri || !enabled) return;
    setLoading(true);
    setError(null);
    try {
      setReport(
        await invoke<InferHubReport>("inferhub_usage", {
          range,
          tzOffsetMin: -new Date().getTimezoneOffset(),
        }),
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setReport(null);
    } finally {
      setLoading(false);
    }
  }, [range, enabled]);

  useEffect(() => {
    void load();
  }, [load]);

  return { report, loading, error, reload: load };
}
