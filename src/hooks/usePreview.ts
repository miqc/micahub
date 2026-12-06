import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { inTauri } from "./useOmpSession";
import { previewMatches, previewSupersedes } from "../lib/preview";
import type { PreviewDevice, PreviewState } from "../types";

const EMPTY: PreviewState = {
  projectId: "",
  chatId: "",
  workspaceId: "",
  status: "empty",
  kind: null,
  url: null,
  entry: null,
  pages: [],
  files: [],
  revision: 0,
  updatedAt: 0,
  error: null,
};

/** Contrato consumido pelo painel de preview. */
export type PreviewView = {
  state: PreviewState;
  /** Força o recarregamento do iframe sem esperar por uma alteração. */
  reloadToken: number;
  reload: () => void;
  /**
   * Re-sincroniza o estado com o backend sem remontar o iframe.
   *
   * Usado no fim de cada turno e ao abrir o painel: garante que um evento
   * perdido (ou emitido antes de a conversa estar definida) não deixe o
   * painel desatualizado.
   */
  sync: () => Promise<void>;
  /** Escolhe a página principal quando o projeto tem várias. */
  setEntry: (entry: string) => Promise<void>;
  /** Abre o arquivo sincronizado no aplicativo padrão do sistema. */
  openExternal: () => Promise<void>;
  device: PreviewDevice;
  setDevice: React.Dispatch<React.SetStateAction<PreviewDevice>>;
};

/**
 * Preview da conversa selecionada.
 *
 * O backend resolve o workspace pelo par `projectId`/`chatId` — a interface
 * nunca envia um caminho. Cada evento carrega os mesmos identificadores, e um
 * evento de outra conversa (ou de uma resposta atrasada) é descartado antes de
 * tocar no estado. O conteúdo e a entrada pertencem ao chat, não ao projeto.
 */
export function usePreview(projectId: string | null, chatId: string | null) {
  const [state, setState] = useState<PreviewState>(EMPTY);
  const [reloadToken, setReloadToken] = useState(0);
  const [device, setDevice] = useState<PreviewDevice>("desktop");
  const projectRef = useRef<string | null>(projectId);
  const chatRef = useRef<string | null>(chatId);
  // Geração do pedido: uma resposta atrasada de outro chat não sobrescreve o
  // estado do chat atual.
  const generation = useRef(0);

  projectRef.current = projectId;
  chatRef.current = chatId;

  useEffect(() => {
    if (!inTauri) return;
    let alive = true;
    const unlisten = listen<PreviewState>("preview://event", (event) => {
      const next = event.payload;
      if (!alive) return;
      // Eventos de outro projeto/chat não podem mexer neste preview.
      if (!previewMatches(next, projectRef.current, chatRef.current)) return;
      setState((current) =>
        previewSupersedes(current, next) ? next : current,
      );
    });
    return () => {
      alive = false;
      void unlisten.then((off) => off());
    };
  }, []);

  // Sincroniza ao trocar de conversa (ou de projeto).
  useEffect(() => {
    if (!inTauri) return;
    const current = ++generation.current;
    if (!projectId || !chatId) {
      setState(EMPTY);
      return;
    }
    let alive = true;
    void invoke<PreviewState>("preview_open", { projectId, chatId })
      .then((next) => {
        if (!alive || current !== generation.current) return;
        setState((state) =>
          previewSupersedes(state, next) ? next : state,
        );
      })
      .catch((reason) => {
        if (!alive || current !== generation.current) return;
        setState({
          ...EMPTY,
          projectId,
          chatId,
          status: "error",
          error: String(reason),
        });
      });
    return () => {
      alive = false;
    };
  }, [projectId, chatId]);

  /**
   * Recarrega a visualização. Também re-sincroniza o espelho: o usuário pode
   * ter alterado um arquivo no editor, fora do agente.
   */
  const reload = useCallback(() => {
    setReloadToken((value) => value + 1);
    const pid = projectRef.current;
    const cid = chatRef.current;
    if (!inTauri || !pid || !cid) return;
    const current = generation.current;
    void invoke<PreviewState>("preview_open", { projectId: pid, chatId: cid })
      .then((next) => {
        if (
          current === generation.current &&
          previewMatches(next, projectRef.current, chatRef.current)
        ) {
          setState((state) =>
            previewSupersedes(state, next) ? next : state,
          );
        }
      })
      .catch(() => undefined);
  }, []);

  const sync = useCallback(async () => {
    const pid = projectRef.current;
    const cid = chatRef.current;
    if (!inTauri || !pid || !cid) return;
    const current = generation.current;
    try {
      const next = await invoke<PreviewState>("preview_open", {
        projectId: pid,
        chatId: cid,
      });
      if (
        current === generation.current &&
        previewMatches(next, projectRef.current, chatRef.current)
      ) {
        setState((state) => (previewSupersedes(state, next) ? next : state));
      }
    } catch {
      // Re-sincronização é complementar: o próximo evento corrige.
    }
  }, []);

  const setEntry = useCallback(async (entry: string) => {
    const pid = projectRef.current;
    const cid = chatRef.current;
    if (!inTauri || !pid || !cid) return;
    try {
      const next = await invoke<PreviewState>("preview_set_entry", {
        projectId: pid,
        chatId: cid,
        entry,
      });
      if (previewMatches(next, projectRef.current, chatRef.current)) {
        setState((state) =>
          previewSupersedes(state, next) ? next : state,
        );
      }
    } catch (reason) {
      setState((current) => ({ ...current, error: String(reason) }));
    }
  }, []);

  const openExternal = useCallback(async () => {
    const pid = projectRef.current;
    const cid = chatRef.current;
    if (!inTauri || !pid || !cid) return;
    try {
      await invoke("preview_reveal", { projectId: pid, chatId: cid });
    } catch {
      // Sem aplicativo padrão para o tipo: nada a fazer além de ignorar.
    }
  }, []);

  return {
    state,
    reloadToken,
    reload,
    sync,
    setEntry,
    openExternal,
    device,
    setDevice,
  } satisfies PreviewView;
}
