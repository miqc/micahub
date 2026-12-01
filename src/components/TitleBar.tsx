import { useEffect, useState, type ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { inTauri } from "../hooks/useOmpSession";
import { BrandMark } from "./icons";

function Glyph({ path }: { path: string }) {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 10 10"
      fill="none"
      stroke="currentColor"
      strokeWidth="1"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}

function Control({
  label,
  onClick,
  danger,
  children,
}: {
  label: string;
  onClick: () => void;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`flex w-11 items-center justify-center transition-colors ${
        danger
          ? "text-mist-300 hover:bg-[#c42b1c] hover:text-white"
          : "text-mist-300 hover:bg-white/[0.07] hover:text-mist-100"
      }`}
    >
      {children}
    </button>
  );
}

export function TitleBar({
  title,
  context,
}: {
  title?: string | null;
  context?: string | null;
}) {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!inTauri) return;
    const win = getCurrentWindow();
    let disposed = false;
    let unlisten: (() => void) | undefined;

    const sync = () => {
      void win
        .isMaximized()
        .then((value) => {
          if (!disposed) setMaximized(value);
        })
        .catch(() => undefined);
    };

    sync();
    void win
      .onResized(sync)
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const minimize = () => {
    if (!inTauri) return;
    void getCurrentWindow().minimize();
  };

  const toggleMaximize = () => {
    if (!inTauri) return;
    void getCurrentWindow().toggleMaximize();
    setMaximized((value) => !value);
  };

  const close = () => {
    if (!inTauri) return;
    void getCurrentWindow().close();
  };

  return (
    <header
      data-tauri-drag-region
      className="flex h-9 shrink-0 select-none items-center justify-between border-b border-white/[0.05] bg-ink-950"
    >
      <div
        data-tauri-drag-region
        className="flex h-full min-w-0 flex-1 items-center gap-2.5 pl-3.5"
      >
        <span data-tauri-drag-region className="flex shrink-0 items-center">
          <BrandMark size={15} />
        </span>
        <span
          data-tauri-drag-region
          className="text-[11.5px] font-semibold tracking-tight text-mist-200"
        >
          MicaHub
        </span>

        {title ? (
          <span
            data-tauri-drag-region
            className="flex min-w-0 items-center gap-2 pl-1"
          >
            <span className="text-[10px] text-mist-500">/</span>
            <span
              data-tauri-drag-region
              className="truncate text-2xs text-mist-400"
            >
              {title}
            </span>
          </span>
        ) : null}
      </div>

      <div className="flex h-full shrink-0 items-center">
        {context ? (
          <span className="mr-3 hidden max-w-[220px] truncate text-[10.5px] text-mist-500 sm:block">
            {context}
          </span>
        ) : null}
        <div className="flex h-full items-stretch">
          <Control label="Minimizar" onClick={minimize}>
            <Glyph path="M2 5h6" />
          </Control>
          <Control
            label={maximized ? "Restaurar" : "Maximizar"}
            onClick={toggleMaximize}
          >
            {maximized ? (
              <Glyph path="M3.5 2.5h4v4h-4zM2.5 3.5v4h4" />
            ) : (
              <Glyph path="M2.5 2.5h5v5h-5z" />
            )}
          </Control>
          <Control label="Fechar" onClick={close} danger>
            <Glyph path="M2.5 2.5l5 5M7.5 2.5l-5 5" />
          </Control>
        </div>
      </div>
    </header>
  );
}
