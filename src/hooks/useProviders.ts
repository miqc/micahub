import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ProviderStatus } from "../types";
import { inTauri } from "./useOmpSession";

/**
 * Chaves de API dos provedores.
 *
 * A chave entra uma vez e não volta: depois de gravar, o backend só informa
 * se está configurada, o e-mail da conta e o saldo. Assim a tela de
 * Configurações pode ser aberta sem expor segredo na interface.
 */
export function useProviders(providerId: string) {
  const [status, setStatus] = useState<ProviderStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!inTauri) return;
    setLoading(true);
    try {
      setStatus(
        await invoke<ProviderStatus>("provider_status", {
          provider: providerId,
        }),
      );
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }, [providerId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const connect = useCallback(
    async (apiKey: string) => {
      setLoading(true);
      setError(null);
      try {
        const next = await invoke<ProviderStatus>("provider_connect", {
          provider: providerId,
          apiKey,
        });
        setStatus(next);
        return next;
      } catch (reason) {
        const message = reason instanceof Error ? reason.message : String(reason);
        setError(message);
        throw new Error(message);
      } finally {
        setLoading(false);
      }
    },
    [providerId],
  );

  const disconnect = useCallback(async () => {
    setLoading(true);
    try {
      await invoke("provider_disconnect", { provider: providerId });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }, [providerId, refresh]);

  return {
    status,
    loading,
    error,
    connect,
    disconnect,
    refresh,
    dismissError: () => setError(null),
  };
}
