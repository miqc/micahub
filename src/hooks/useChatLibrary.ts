import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import type { ChatCategory } from "../types";
import { inTauri } from "./useOmpSession";

function errorText(error: unknown) {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

type Result<T> = { ok: true; data: T } | { ok: false };

/**
 * Categorias personalizadas e operações de histórico que vivem fora do OMP.
 *
 * O agrupamento é do MicaHub (`library.json`), então não depende do arquivo da
 * sessão: renomear, mover ou excluir conversas não reescreve o JSONL do OMP.
 * As listas de conversas continuam no `useOmpSession`; depois de cada mutação
 * quem chama recarrega o histórico para ver o resultado aplicado.
 */
export function useChatLibrary() {
  const [categories, setCategories] = useState<ChatCategory[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!inTauri) return;
    let alive = true;
    void invoke<ChatCategory[]>("chat_categories")
      .then((list) => {
        if (alive) setCategories(list);
      })
      .catch((reason) => {
        if (alive) setError(errorText(reason));
      });
    return () => {
      alive = false;
    };
  }, []);

  const perform = useCallback(
    async <T,>(command: string, args?: Record<string, unknown>): Promise<Result<T>> => {
      if (!inTauri) return { ok: false };
      setError(null);
      try {
        return { ok: true, data: await invoke<T>(command, args) };
      } catch (reason) {
        setError(errorText(reason));
        return { ok: false };
      }
    },
    [],
  );

  /** Aplica a lista devolvida pelo backend depois de cada mutação. */
  const apply = useCallback((result: Result<ChatCategory[]>) => {
    if (!result.ok) return false;
    setCategories(result.data);
    return true;
  }, []);

  const createCategory = useCallback(
    async (name: string) =>
      apply(await perform<ChatCategory[]>("chat_category_create", { name })),
    [apply, perform],
  );

  const renameCategory = useCallback(
    async (id: string, name: string) =>
      apply(await perform<ChatCategory[]>("chat_category_rename", { id, name })),
    [apply, perform],
  );

  const deleteCategory = useCallback(
    async (id: string) =>
      apply(await perform<ChatCategory[]>("chat_category_delete", { id })),
    [apply, perform],
  );

  /** Move a conversa para uma categoria; `null` devolve ao grupo por data. */
  const setCategory = useCallback(
    async (path: string, category: string | null) =>
      (await perform<void>("chat_session_category", { path, category })).ok,
    [perform],
  );

  /** Fixa ou solta a conversa no topo do histórico. */
  const setPinned = useCallback(
    async (path: string, pinned: boolean) =>
      (await perform<void>("chat_session_pin", { path, pinned })).ok,
    [perform],
  );

  const renameSession = useCallback(
    async (path: string, title: string) =>
      (await perform<string>("omp_session_rename", { path, title })).ok,
    [perform],
  );

  const deleteSession = useCallback(
    async (path: string, projectId?: string | null) =>
      (await perform<void>("omp_session_delete", {
        path,
        projectId: projectId ?? null,
      })).ok,
    [perform],
  );

  const dismissError = useCallback(() => setError(null), []);

  return {
    categories,
    error,
    createCategory,
    renameCategory,
    deleteCategory,
    setCategory,
    setPinned,
    renameSession,
    deleteSession,
    dismissError,
  };
}
