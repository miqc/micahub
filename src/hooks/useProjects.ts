import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { inTauri } from "./useOmpSession";

export type ProjectView = {
  id: string;
  name: string;
  path: string;
  exists: boolean;
  problem: string | null;
  lastOpenedAt: number;
};

export type ProjectsState = {
  activeId: string | null;
  items: ProjectView[];
};

const EMPTY: ProjectsState = { activeId: null, items: [] };

function errorText(error: unknown) {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Projetos registrados pelo usuário.
 *
 * O cadastro vive no processo (arquivo de configuração) e é a única fonte do
 * `cwd` do agente; aqui só se dispara o comando e se guarda o resultado.
 */
export function useProjects() {
  const [state, setState] = useState<ProjectsState>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!inTauri) return;
    try {
      setState(await invoke<ProjectsState>("projects_state"));
    } catch (reason) {
      setError(errorText(reason));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = useCallback(
    async (command: string, args: Record<string, unknown>) => {
      if (!inTauri) return null;
      setBusy(true);
      setError(null);
      try {
        const next = await invoke<ProjectsState>(command, args);
        setState(next);
        return next;
      } catch (reason) {
        setError(errorText(reason));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  /** Abre o explorador nativo e cadastra a pasta escolhida. */
  const pickAndAdd = useCallback(async () => {
    if (!inTauri) return null;
    setError(null);
    let selected: string | null = null;
    try {
      const result = await open({
        directory: true,
        multiple: false,
        title: "Selecionar pasta do projeto",
      });
      selected = typeof result === "string" ? result : null;
    } catch (reason) {
      setError(errorText(reason));
      return null;
    }
    // Cancelar no diálogo não é erro nem altera o projeto ativo.
    if (!selected) return null;
    return run("project_add", { path: selected });
  }, [run]);

  const activate = useCallback((id: string) => run("project_activate", { id }), [run]);
  const remove = useCallback((id: string) => run("project_remove", { id }), [run]);
  const deactivate = useCallback(() => run("project_deactivate", {}), [run]);
  const addPath = useCallback((path: string) => run("project_add", { path }), [run]);

  const active = useMemo(
    () => state.items.find((item) => item.id === state.activeId) ?? null,
    [state],
  );

  return {
    items: state.items,
    active,
    busy,
    error,
    refresh,
    pickAndAdd,
    addPath,
    activate,
    remove,
    deactivate,
    dismissError: useCallback(() => setError(null), []),
  };
}
