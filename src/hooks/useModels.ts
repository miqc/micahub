import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "./useOmpSession";
import type { ModelsState } from "../types";

/** Mesmo TTL do backend: evita baixar o catálogo a cada abertura. */
const AUTO_SYNC_MS = 6 * 60 * 60 * 1000;

function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Catálogo InferHub + stack de modelos.
 *
 * O catálogo e o stack vivem no backend (`models.json`); este hook só mantém a
 * cópia de tela, dispara o sync automático e serializa as ações do usuário.
 */
export type ModelsController = {
  state: ModelsState | null;
  error: string | null;
  syncing: boolean;
  saving: boolean;
  sync: (force?: boolean) => Promise<ModelsState | null>;
  setStack: (ids: string[]) => Promise<ModelsState | null>;
  toggle: (id: string) => Promise<ModelsState | null>;
  /** Favoritos (`provedor::id`), independentes do stack. */
  setFavorites: (keys: string[]) => Promise<ModelsState | null>;
  toggleFavorite: (key: string) => Promise<ModelsState | null>;
};

export function useModels(): ModelsController {
  const [state, setState] = useState<ModelsState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const savingRef = useRef(false);

  const sync = useCallback(async (force = false) => {
    if (!inTauri || busy.current) return null;
    busy.current = true;
    setSyncing(true);
    setError(null);
    try {
      const next = await invoke<ModelsState>("models_sync", { force });
      setState(next);
      return next;
    } catch (reason) {
      // O catálogo em cache continua válido: só o aviso muda.
      setError(errorText(reason));
      return null;
    } finally {
      busy.current = false;
      setSyncing(false);
    }
  }, []);

  const setStack = useCallback(async (ids: string[]) => {
    if (!inTauri || savingRef.current) return null;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const next = await invoke<ModelsState>("models_set_stack", { ids });
      setState(next);
      return next;
    } catch (reason) {
      setError(errorText(reason));
      return null;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, []);

  const toggle = useCallback(
    async (id: string) => {
      const current = state?.stack ?? [];
      const ids = current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id];
      return setStack(ids);
    },
    [setStack, state?.stack],
  );

  const setFavorites = useCallback(async (keys: string[]) => {
    if (!inTauri || savingRef.current) return null;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const next = await invoke<ModelsState>("models_set_favorites", { keys });
      setState(next);
      return next;
    } catch (reason) {
      setError(errorText(reason));
      return null;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, []);

  const toggleFavorite = useCallback(
    async (key: string) => {
      const current = state?.favorites ?? [];
      const keys = current.includes(key)
        ? current.filter((item) => item !== key)
        : [...current, key];
      return setFavorites(keys);
    },
    [setFavorites, state?.favorites],
  );

  useEffect(() => {
    if (!inTauri) return;
    let disposed = false;

    invoke<ModelsState>("models_state")
      .then((initial) => {
        if (disposed) return;
        setState(initial);
        // Sem catálogo ou com cache vencido: consulta a fonte em segundo plano.
        if (!initial.syncedAt || initial.stale) void sync(false);
      })
      .catch((reason) => {
        if (!disposed) setError(errorText(reason));
      });

    const timer = window.setInterval(() => void sync(false), AUTO_SYNC_MS);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [sync]);

  return {
    state,
    error,
    syncing,
    saving,
    sync,
    setStack,
    toggle,
    setFavorites,
    toggleFavorite,
  };
}
