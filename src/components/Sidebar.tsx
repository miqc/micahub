import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  categoryCounts,
  FILTER_ALL,
  FILTER_PINNED,
  filterKey,
  historySections,
  sameFilter,
  type HistoryFilter,
} from "../lib/history";
import { basename, samePath } from "../lib/paths";
import { relativeTime } from "../lib/time";
import { DURATION, EASE, quick, staggerItem } from "../lib/motion";
import type { ChatCategory, SessionSummary } from "../types";
import { Icon, type IconName } from "./icons";
import { EmptyHistoryArt } from "./illustrations";
import { SidebarResizer } from "./SidebarResizer";

const MENU_WIDTH = 216;

/** Campo curto de edição: Enter confirma, Esc cancela, sair confirma. */
function InlineInput({
  value,
  placeholder,
  className,
  onCommit,
  onCancel,
}: {
  value: string;
  placeholder: string;
  className: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(value);
  // Enter e o blur que vem em seguida não podem confirmar duas vezes.
  const done = useRef(false);

  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    if (commit) onCommit(draft.trim());
    else onCancel();
  };

  return (
    <input
      autoFocus
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          finish(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          finish(false);
        }
      }}
      onBlur={() => finish(true)}
      placeholder={placeholder}
      spellCheck={false}
      className={className}
    />
  );
}

function MenuItem({
  icon,
  label,
  checked,
  danger,
  onClick,
}: {
  icon: IconName;
  label: string;
  checked?: boolean;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-2 rounded-[7px] px-2 py-1.5 text-left text-[11.5px] transition-colors ${
        danger
          ? "text-red-300 hover:bg-red-400/10"
          : "text-mist-200 hover:bg-white/[0.06] hover:text-mist-100"
      }`}
    >
      <Icon name={icon} size={12} className="shrink-0 opacity-80" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {checked ? (
        <Icon name="check" size={11} className="shrink-0 text-accent" />
      ) : null}
    </button>
  );
}

/** Pastilha de filtro: uma linha, sem borda, seleção em verde suave. */
function Chip({
  selected,
  room,
  onClick,
  onContextMenu,
  title,
  children,
}: {
  selected: boolean;
  /** Reserva o canto direito para o botão de opções da categoria ativa. */
  room?: boolean;
  onClick: () => void;
  onContextMenu?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  title?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      onContextMenu={onContextMenu}
      aria-pressed={selected}
      title={title}
      className={`flex h-6 shrink-0 items-center gap-1 rounded-full pl-2 text-[11px] leading-none transition-colors ${
        room ? "pr-[22px]" : "pr-2"
      } ${
        selected
          ? "bg-accent/[0.13] text-accent"
          : "text-mist-400 hover:bg-white/[0.05] hover:text-mist-200"
      }`}
    >
      {children}
    </button>
  );
}

function HistoryRow({
  item,
  active,
  busy,
  background,
  backgroundBusy,
  disabled,
  locked,
  index,
  editing,
  categoryName,
  onClick,
  onStartRename,
  onCancelRename,
  onCommitRename,
  onOpenMenu,
}: {
  item: SessionSummary;
  active: boolean;
  busy: boolean;
  /** Rodando no painel ao lado, fora da vista. */
  background: boolean;
  /** A sessão ao lado está executando agora (não só aberta). */
  backgroundBusy: boolean;
  disabled: boolean;
  /** Turno em execução nesta conversa: o arquivo está em uso. */
  locked: boolean;
  index: number;
  editing: boolean;
  /** Categoria da conversa, quando houver. */
  categoryName: string | null;
  onClick: () => void;
  onStartRename: () => void;
  onCancelRename: () => void;
  onCommitRename: (title: string) => void;
  onOpenMenu: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const cwd = item.projectName ?? (item.cwd ? basename(item.cwd) : null);

  return (
    <motion.div
      title={`${item.title}${cwd ? `\n${cwd}` : ""}`}
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={staggerItem(index)}
      className={`group relative overflow-hidden rounded-[7px] transition-colors ${
        active ? "bg-white/[0.06]" : "hover:bg-white/[0.035]"
      } ${disabled ? "opacity-50" : ""}`}
    >
      {/* Indicador único: ao trocar de conversa ele desliza, em vez de piscar. */}
      {active ? (
        <motion.span
          layoutId="session-active-bar"
          transition={{ duration: DURATION.base, ease: EASE }}
          className="absolute bottom-1.5 left-0 top-1.5 w-[2px] rounded-full bg-accent"
        />
      ) : null}

      {editing ? (
        <div className="flex flex-col gap-1 px-1.5 py-1.5">
          <InlineInput
            value={item.title}
            placeholder="Nome da conversa"
            onCommit={(title) => {
              if (title && title !== item.title) onCommitRename(title);
              else onCancelRename();
            }}
            onCancel={onCancelRename}
            className="w-full rounded-[6px] border border-accent/40 bg-ink-850 px-1.5 py-1 text-[12.5px] leading-4 text-mist-100 outline-none"
          />
          <span className="pl-1 text-[10px] text-mist-500">
            Enter salva · Esc cancela
          </span>
        </div>
      ) : (
        <button
          type="button"
          onClick={onClick}
          disabled={disabled}
          className="flex w-full items-center gap-2 py-[7px] pl-2.5 pr-2 text-left disabled:cursor-default"
        >
          <span
            className={`min-w-0 flex-1 truncate text-[12.5px] leading-4 ${
              active
                ? "font-medium text-mist-100"
                : "text-mist-200 group-hover:text-mist-100"
            }`}
          >
            {item.title}
          </span>

          {categoryName && !busy && !background ? (
            <span title={categoryName} className="flex shrink-0">
              <Icon name="tag" size={9} className="text-mist-500/70" />
            </span>
          ) : null}

          {busy || background ? (
            <span
              className="flex shrink-0 items-center gap-1"
              title={
                busy || backgroundBusy
                  ? "Executando"
                  : "Aberta no painel ao lado"
              }
            >
              <Icon
                name="spinner"
                size={11}
                className={`shrink-0 ${
                  busy || backgroundBusy
                    ? "animate-spin-slow text-accent"
                    : "text-accent/40"
                }`}
              />
              {background ? (
                <span className="text-[9px] uppercase tracking-wide text-accent/60">
                  lado
                </span>
              ) : null}
            </span>
          ) : (
            <span
              className={`shrink-0 text-[10px] tabular-nums ${
                active ? "text-accent/70" : "text-mist-500"
              }`}
            >
              {relativeTime(item.updatedAt)}
            </span>
          )}
        </button>
      )}

      {/* Controles sobrepostos à direita: o degradê (`row-fade`) cobre o que
          passa por baixo — o fim do título e o horário — e termina exatamente
          na cor de fundo da linha. Fora do hover nada é reservado. */}
      {!editing ? (
        <div
          className={`absolute inset-y-0 right-0 flex items-center pr-1 ${
            disabled || locked
              ? "hidden"
              : "opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100"
          }`}
        >
          <div
            aria-hidden
            data-tint={active ? "active" : undefined}
            className="row-fade pointer-events-none absolute inset-y-0 right-0 w-[76px]"
          />
          <div className="relative flex items-center gap-0.5">
            <button
              type="button"
              onClick={onStartRename}
              aria-label={`Renomear "${item.title}"`}
              title="Renomear"
              className="flex h-5 w-5 items-center justify-center rounded text-mist-500 transition-colors hover:bg-white/[0.08] hover:text-mist-100"
            >
              <Icon name="pencil" size={10} />
            </button>
            <button
              type="button"
              onClick={onOpenMenu}
              aria-label={`Mais ações para "${item.title}"`}
              title="Mais ações"
              className="flex h-5 w-5 items-center justify-center rounded text-mist-500 transition-colors hover:bg-white/[0.08] hover:text-mist-100"
            >
              <Icon name="more" size={12} />
            </button>
          </div>
        </div>
      ) : null}
    </motion.div>
  );
}

export function Sidebar({
  connected,
  open,
  onToggleOpen,
  activePath,
  projectSwitcher,
  sessions,
  categories,
  error,
  onDismissError,
  resuming,
  onNewSession,
  onOpenSession,
  onOpenBeside,
  onRenameSession,
  onDeleteSession,
  onMoveSession,
  onPinSession,
  onCreateCategory,
  onRenameCategory,
  onDeleteCategory,
  backgroundPath,
  backgroundBusy,
  busyPath,
  width,
  onWidthChange,
}: {
  connected: boolean;
  open: boolean;
  /** Largura da coluna aberta; o arrasto da alça a altera. */
  width: number;
  onWidthChange: (width: number) => void;
  onToggleOpen: () => void;
  activePath: string | null;
  /** Seletor de projetos montado pela tela (o Sidebar não conhece o cadastro). */
  projectSwitcher: ReactNode;
  sessions: SessionSummary[];
  /** Categorias personalizadas, na ordem de criação. */
  categories: ChatCategory[];
  /** Falha de uma operação de histórico (renomear, excluir, categorias). */
  error?: string | null;
  onDismissError?: () => void;
  resuming: string | null;
  onNewSession: () => void;
  onOpenSession: (summary: SessionSummary) => void;
  /** Abre a conversa em painel ao lado, sem torná-la a sessão ativa. */
  onOpenBeside: (summary: SessionSummary) => void;
  onRenameSession: (summary: SessionSummary, title: string) => Promise<boolean>;
  onDeleteSession: (summary: SessionSummary) => Promise<void>;
  onMoveSession: (summary: SessionSummary, category: string | null) => Promise<void>;
  /** Fixa/solta a conversa no topo do histórico. */
  onPinSession: (summary: SessionSummary) => Promise<void>;
  onCreateCategory: (name: string) => Promise<boolean>;
  onRenameCategory: (id: string, name: string) => Promise<boolean>;
  onDeleteCategory: (id: string) => Promise<boolean>;
  /** Conversa rodando na sessão secundária (painel ao lado, mesmo fechado). */
  backgroundPath: string | null;
  backgroundBusy: boolean;
  /** Conversa com um turno em execução: renomear/excluir fica bloqueado. */
  busyPath?: string | null;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<HistoryFilter>(FILTER_ALL);
  const reduce = useReducedMotion();
  // Renomear conversa: um campo por vez, dentro da própria linha.
  const [renaming, setRenaming] = useState<string | null>(null);
  // Criar (`id: null`) ou renomear uma categoria.
  const [categoryEdit, setCategoryEdit] = useState<{
    id: string | null;
    name: string;
  } | null>(null);
  // Menu de ações da conversa, posicionado a partir do botão (fora do scroll).
  const [menu, setMenu] = useState<{
    item: SessionSummary;
    x: number;
    y: number;
    confirmDelete: boolean;
  } | null>(null);
  // Menu da categoria (renomear/excluir), a partir da pastilha.
  const [categoryMenu, setCategoryMenu] = useState<{
    category: ChatCategory;
    x: number;
    y: number;
    confirmDelete: boolean;
  } | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const chipsRef = useRef<HTMLDivElement | null>(null);
  const [chipsOverflow, setChipsOverflow] = useState(false);
  const pendingFocus = useRef(false);

  useEffect(() => {
    if (!menu && !categoryMenu) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenu(null);
        setCategoryMenu(null);
      }
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [menu, categoryMenu]);

  // Categoria excluída em outra janela não pode continuar filtrando a lista.
  useEffect(() => {
    if (
      filter.kind === "category" &&
      !categories.some((category) => category.id === filter.id)
    ) {
      setFilter(FILTER_ALL);
    }
  }, [categories, filter]);

  // Atalhos: busca (Ctrl K), recolher a lateral (Ctrl B) e nova sessão
  // (Ctrl Shift N). Ficam no componente porque todos agem sobre o histórico.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        if (open) {
          searchRef.current?.focus();
          searchRef.current?.select();
        } else {
          // Reabrir e focar depois que a coluna entra no layout.
          pendingFocus.current = true;
          onToggleOpen();
        }
      } else if (key === "b") {
        event.preventDefault();
        onToggleOpen();
      } else if (key === "n" && event.shiftKey) {
        event.preventDefault();
        if (connected) onNewSession();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [connected, onNewSession, onToggleOpen, open]);

  useEffect(() => {
    if (!open || !pendingFocus.current) return;
    pendingFocus.current = false;
    searchRef.current?.focus();
  }, [open]);

  const categoryNames = useMemo(() => {
    const names: Record<string, string> = {};
    for (const category of categories) names[category.id] = category.name;
    return names;
  }, [categories]);

  const counts = useMemo(
    () => categoryCounts(sessions, categories),
    [categories, sessions],
  );
  const pinnedCount = useMemo(
    () => sessions.filter((item) => item.pinned).length,
    [sessions],
  );
  // A fileira de filtros rola na horizontal quando não cabe. Sem uma pista
  // visual a categoria cortada na borda parece um erro de layout, então o
  // degradê só aparece quando de fato há conteúdo escondido.
  useEffect(() => {
    const node = chipsRef.current;
    if (!node) return;
    const update = () =>
      setChipsOverflow(node.scrollWidth > node.clientWidth + 1);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [categories, pinnedCount]);

  const sections = useMemo(
    () => historySections(sessions, categories, filter, query),
    [categories, filter, query, sessions],
  );
  const total = sections.reduce((sum, section) => sum + section.items.length, 0);

  let rowIndex = 0;

  const openMenu = (
    event: React.MouseEvent<HTMLButtonElement>,
    item: SessionSummary,
  ) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu({
      item,
      x: Math.max(8, Math.min(rect.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8)),
      y: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 360)),
      confirmDelete: false,
    });
  };

  const openCategoryMenu = (
    event: React.MouseEvent<HTMLButtonElement>,
    category: ChatCategory,
  ) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setCategoryMenu({
      category,
      x: Math.max(8, Math.min(rect.left, window.innerWidth - MENU_WIDTH - 8)),
      y: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 180)),
      confirmDelete: false,
    });
  };

  const runMenuAction = (action: () => void) => {
    setMenu(null);
    action();
  };

  const activeFilter = filterKey(filter);

  return (
    // A alça fica fora do `aside` (que recorta o conteúdo durante o
    // recolhimento): só existe com a coluna aberta, encostada na borda.
    <>
    <motion.aside
      initial={false}
      animate={{ width: open ? width : 0 }}
      transition={{ duration: reduce ? 0 : DURATION.slow, ease: EASE }}
      aria-hidden={open ? undefined : true}
      inert={!open}
      className={`flex shrink-0 flex-col overflow-hidden bg-ink-900 ${
        open ? "border-r border-white/[0.05]" : ""
      }`}
    >
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            key="expanded"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { ...quick, delay: 0.06 } }}
            exit={{ opacity: 0, transition: quick }}
            style={{ width }}
            className="flex min-h-0 flex-1 flex-col"
          >
            {/* Cabeçalho: projeto + recolher. Sem rótulo "Projeto" — o cartão
                já diz o que é, e o espaço vertical é do histórico. */}
            <div className="flex items-center gap-1 pl-2 pr-1.5 pt-2">
              <div className="min-w-0 flex-1">{projectSwitcher}</div>
              <button
                type="button"
                onClick={onToggleOpen}
                aria-label="Recolher barra lateral"
                aria-expanded
                title="Recolher barra lateral (Ctrl B)"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-mist-500 transition-colors hover:bg-white/[0.06] hover:text-mist-200"
              >
                <Icon name="panel-close" size={13} />
              </button>
            </div>

            <div className="flex flex-col gap-1 px-2 pb-2 pt-2">
              {/* Busca: campo discreto que ganha superfície só ao focar. O
                  atalho fica visível para ser descobrível sem tooltip. */}
              <label className="group flex h-8 items-center gap-2 rounded-[7px] border border-transparent px-2 transition-colors hover:bg-white/[0.035] focus-within:border-white/[0.1] focus-within:bg-ink-850">
                <Icon
                  name="search"
                  size={12}
                  className="shrink-0 text-mist-500 group-focus-within:text-mist-300"
                />
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    event.preventDefault();
                    if (query) setQuery("");
                    else event.currentTarget.blur();
                  }}
                  placeholder="Buscar conversas"
                  aria-label="Buscar conversas"
                  spellCheck={false}
                  className="min-w-0 flex-1 bg-transparent text-xs text-mist-100 outline-none placeholder:text-mist-500"
                />
                <AnimatePresence initial={false}>
                  {query ? (
                    <motion.button
                      type="button"
                      aria-label="Limpar busca"
                      onClick={() => {
                        setQuery("");
                        searchRef.current?.focus();
                      }}
                      initial={{ opacity: 0, scale: 0.8 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.8 }}
                      transition={quick}
                      className="shrink-0 text-mist-500 transition-colors hover:text-mist-200"
                    >
                      <Icon name="close" size={11} />
                    </motion.button>
                  ) : (
                    <motion.span
                      key="hint"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      className="shrink-0 rounded border border-white/[0.07] px-1 py-px text-[9.5px] leading-none text-mist-500"
                    >
                      Ctrl K
                    </motion.span>
                  )}
                </AnimatePresence>
              </label>

              {/* Sem `disabled`: parado, o clique sobe o OMP e já cria a
                  sessão. Antes o botão ficava inerte justamente quando o
                  processo tinha caído, sem caminho de volta pela lateral. */}
              <button
                type="button"
                onClick={onNewSession}
                title="Nova sessão (Ctrl Shift N)"
                className="group flex h-8 items-center gap-2 rounded-[7px] px-2 text-left text-[12.5px] text-mist-200 transition-colors hover:bg-white/[0.045] hover:text-mist-100 disabled:cursor-default disabled:text-mist-500 disabled:hover:bg-transparent"
              >
                <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] bg-accent/10 text-accent transition-colors group-hover:bg-accent/15">
                  <Icon name="plus" size={11} strokeWidth={2.2} />
                </span>
                <span className="min-w-0 flex-1 truncate">Nova sessão</span>
              </button>
            </div>

            <div className="border-t border-white/[0.05]" />

            {/* Filtros: categorias como pastilhas, não como seções. O que era
                um bloco de altura fixa por categoria virou uma linha. */}
            <div className="relative shrink-0">
              <div
                ref={chipsRef}
                className="flex items-center gap-1 overflow-x-auto px-2 py-2 pr-5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
              <Chip
                selected={activeFilter === "all"}
                onClick={() => setFilter(FILTER_ALL)}
                title="Todas as conversas, por período"
              >
                Todas
              </Chip>
              <Chip
                selected={activeFilter === "pinned"}
                onClick={() => setFilter(FILTER_PINNED)}
                title="Conversas fixadas"
              >
                <Icon name="pin" size={9} className="shrink-0" />
                Fixadas
                {pinnedCount > 0 ? (
                  <span className="tabular-nums opacity-60">{pinnedCount}</span>
                ) : null}
              </Chip>

              {categories.map((category) =>
                categoryEdit?.id === category.id ? (
                  <InlineInput
                    key={`edit-${category.id}`}
                    value={categoryEdit.name}
                    placeholder="Nome da categoria"
                    onCommit={(name) => {
                      setCategoryEdit(null);
                      if (name && name !== category.name) {
                        void onRenameCategory(category.id, name);
                      }
                    }}
                    onCancel={() => setCategoryEdit(null)}
                    className="h-6 w-[124px] shrink-0 rounded-full border border-accent/40 bg-ink-850 px-2 text-[11px] text-mist-100 outline-none"
                  />
                ) : (
                  <div key={category.id} className="relative shrink-0">
                    <Chip
                      selected={activeFilter === `category:${category.id}`}
                      room={activeFilter === `category:${category.id}`}
                      onClick={() =>
                        setFilter({ kind: "category", id: category.id })
                      }
                      onContextMenu={(event) => {
                        event.preventDefault();
                        openCategoryMenu(event, category);
                      }}
                      title={`${category.name} · ${counts[category.id] ?? 0} conversas`}
                    >
                      <span className="max-w-[104px] truncate">
                        {category.name}
                      </span>
                      <span className="tabular-nums opacity-60">
                        {counts[category.id] ?? 0}
                      </span>
                    </Chip>
                    {activeFilter === `category:${category.id}` ? (
                      <button
                        type="button"
                        onClick={(event) => openCategoryMenu(event, category)}
                        aria-label={`Opções da categoria "${category.name}"`}
                        title="Renomear ou excluir"
                        className="absolute right-0.5 top-1/2 flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded text-accent/70 transition-colors hover:bg-accent/10 hover:text-accent"
                      >
                        <Icon name="more" size={9} />
                      </button>
                    ) : null}
                  </div>
                ),
              )}

              {categoryEdit?.id === null ? (
                <InlineInput
                  value=""
                  placeholder="Nova categoria"
                  onCommit={(name) => {
                    setCategoryEdit(null);
                    if (name) void onCreateCategory(name);
                  }}
                  onCancel={() => setCategoryEdit(null)}
                  className="h-6 w-[124px] shrink-0 rounded-full border border-accent/40 bg-ink-850 px-2 text-[11px] text-mist-100 outline-none placeholder:text-mist-500"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => setCategoryEdit({ id: null, name: "" })}
                  aria-label="Nova categoria"
                  title="Nova categoria"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-mist-500 transition-colors hover:bg-white/[0.05] hover:text-mist-200"
                >
                  <Icon name="plus" size={10} />
                </button>
              )}
              </div>

              {chipsOverflow ? (
                <div
                  aria-hidden
                  className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-ink-900 via-ink-900/85 to-transparent"
                />
              ) : null}
            </div>

            <div
              className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pb-3 [scrollbar-gutter:stable]"
              onScroll={() => {
                setMenu(null);
                setCategoryMenu(null);
              }}
            >
              {error ? (
                <div className="mx-1 mb-2 flex items-start gap-2 rounded-[8px] border border-amber-400/25 bg-amber-400/[0.06] px-2 py-1.5">
                  <Icon
                    name="warning"
                    size={11}
                    className="mt-0.5 shrink-0 text-amber-300/90"
                  />
                  <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[10.5px] leading-4 text-amber-200/90">
                    {error}
                  </p>
                  {onDismissError ? (
                    <button
                      type="button"
                      onClick={onDismissError}
                      aria-label="Fechar aviso"
                      className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-amber-200/70 hover:text-amber-100"
                    >
                      <Icon name="close" size={9} />
                    </button>
                  ) : null}
                </div>
              ) : null}

              {sessions.length === 0 && categories.length === 0 ? (
                <motion.div
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ ...quick, delay: 0.04 }}
                  className="flex min-h-full flex-col items-center justify-center px-4 py-8 text-center"
                >
                  <EmptyHistoryArt className="mb-3 h-[68px] w-[98px] text-mist-500" />
                  <p className="text-[11.5px] leading-5 text-mist-400">
                    Nenhuma conversa neste diretório.
                  </p>
                  <p className="mt-0.5 text-[10.5px] leading-4 text-mist-500">
                    Cada pasta tem o seu próprio histórico.
                  </p>
                </motion.div>
              ) : sections.length === 0 ? (
                <motion.div
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ ...quick, delay: 0.04 }}
                  className="flex min-h-full flex-col items-center justify-center px-4 py-8 text-center"
                >
                  <Icon
                    name={query.trim() ? "search" : "pin"}
                    size={15}
                    className="mb-2 text-ink-400"
                  />
                  <p className="text-[11.5px] leading-5 text-mist-500">
                    {query.trim()
                      ? "Nenhuma conversa encontrada para essa busca."
                      : filter.kind === "pinned"
                        ? "Nenhuma conversa fixada."
                        : "Nenhuma conversa nesta categoria."}
                  </p>
                  <p className="mt-0.5 text-[10.5px] leading-4 text-mist-500/80">
                    {query.trim()
                      ? "A busca considera título, pasta e categoria."
                      : "Use o menu ⋯ de uma conversa para organizá-la."}
                  </p>
                </motion.div>
              ) : (
                <div className="flex flex-col">
                  {sections.map((section) => (
                    <div key={section.key} className="flex flex-col gap-px">
                      <div className="sticky top-0 z-10 -mx-2 flex items-center gap-1.5 bg-ink-900/95 px-3 pb-1 pt-3 backdrop-blur-sm">
                        {section.pinned ? (
                          <Icon
                            name="pin"
                            size={9}
                            className="shrink-0 text-mist-500"
                          />
                        ) : null}
                        <span className="text-[10px] font-medium uppercase tracking-[0.08em] text-mist-500">
                          {section.label}
                        </span>
                        {filter.kind === "category" && !query.trim() ? (
                          <span className="ml-auto text-[10px] tabular-nums text-mist-500/70">
                            {section.items.length}
                          </span>
                        ) : null}
                      </div>

                      {section.items.map((item) => (
                        <HistoryRow
                          key={item.path}
                          item={item}
                          index={rowIndex++}
                          active={samePath(activePath, item.path)}
                          busy={resuming === item.path}
                          background={
                            !samePath(item.path, activePath) &&
                            samePath(item.path, backgroundPath)
                          }
                          backgroundBusy={backgroundBusy}
                          disabled={Boolean(resuming)}
                          locked={samePath(busyPath ?? null, item.path)}
                          editing={renaming === item.path}
                          categoryName={
                            item.category
                              ? (categoryNames[item.category] ?? null)
                              : null
                          }
                          onClick={() => onOpenSession(item)}
                          onStartRename={() => setRenaming(item.path)}
                          onCancelRename={() => setRenaming(null)}
                          onCommitRename={(title) => {
                            setRenaming(null);
                            void onRenameSession(item, title);
                          }}
                          onOpenMenu={(event) => openMenu(event, item)}
                        />
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Rodapé: estado da conexão e tamanho do histórico. Configurações
                ficam no rail, que é a navegação sempre visível. */}
          </motion.div>
        ) : null}
      </AnimatePresence>

      {categoryMenu
        ? createPortal(
            <>
              <div
                className="fixed inset-0 z-[70]"
                onClick={() => setCategoryMenu(null)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setCategoryMenu(null);
                }}
              />
              <div
                className="fixed z-[71] w-[216px] overflow-hidden rounded-[10px] border border-white/[0.08] bg-ink-850 p-1 shadow-2xl"
                style={{ left: categoryMenu.x, top: categoryMenu.y }}
                role="menu"
              >
                <p className="truncate px-2 py-1 text-[9.5px] font-semibold uppercase tracking-[0.12em] text-mist-500">
                  {categoryMenu.category.name}
                </p>
                <MenuItem
                  icon="pencil"
                  label="Renomear categoria"
                  onClick={() => {
                    const category = categoryMenu.category;
                    setCategoryMenu(null);
                    setCategoryEdit({ id: category.id, name: category.name });
                  }}
                />
                <div className="my-1 border-t border-white/[0.06]" />
                <MenuItem
                  icon="trash"
                  danger
                  label={
                    categoryMenu.confirmDelete
                      ? "Confirmar exclusão"
                      : "Excluir categoria"
                  }
                  onClick={() => {
                    if (!categoryMenu.confirmDelete) {
                      setCategoryMenu({ ...categoryMenu, confirmDelete: true });
                      return;
                    }
                    const id = categoryMenu.category.id;
                    setCategoryMenu(null);
                    if (sameFilter(filter, { kind: "category", id })) {
                      setFilter(FILTER_ALL);
                    }
                    void onDeleteCategory(id);
                  }}
                />
              </div>
            </>,
            document.body,
          )
        : null}

      {menu
        ? createPortal(
            <>
              <div
                className="fixed inset-0 z-[70]"
                onClick={() => setMenu(null)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setMenu(null);
                }}
              />
              <div
                className="fixed z-[71] w-[216px] overflow-hidden rounded-[10px] border border-white/[0.08] bg-ink-850 p-1 shadow-2xl"
                style={{ left: menu.x, top: menu.y }}
                role="menu"
              >
                <MenuItem
                  icon="split"
                  label="Abrir ao lado"
                  onClick={() =>
                    runMenuAction(() => onOpenBeside(menu.item))
                  }
                />
                <MenuItem
                  icon="pin"
                  label={menu.item.pinned ? "Desafixar" : "Fixar no topo"}
                  onClick={() =>
                    runMenuAction(() => void onPinSession(menu.item))
                  }
                />
                <MenuItem
                  icon="pencil"
                  label="Renomear"
                  onClick={() =>
                    runMenuAction(() => setRenaming(menu.item.path))
                  }
                />

                <div className="my-1 border-t border-white/[0.06]" />
                <p className="px-2 py-1 text-[9.5px] font-semibold uppercase tracking-[0.12em] text-mist-500">
                  Mover para
                </p>
                <div className="max-h-40 overflow-y-auto">
                  <MenuItem
                    icon="chat"
                    label="Sem categoria"
                    checked={!menu.item.category}
                    onClick={() =>
                      runMenuAction(() => {
                        if (menu.item.category) {
                          void onMoveSession(menu.item, null);
                        }
                      })
                    }
                  />
                  {categories.map((category) => (
                    <MenuItem
                      key={category.id}
                      icon="tag"
                      label={category.name}
                      checked={menu.item.category === category.id}
                      onClick={() =>
                        runMenuAction(() => {
                          if (menu.item.category !== category.id) {
                            void onMoveSession(menu.item, category.id);
                          }
                        })
                      }
                    />
                  ))}
                </div>

                <div className="my-1 border-t border-white/[0.06]" />
                <MenuItem
                  icon="trash"
                  danger
                  label={menu.confirmDelete ? "Confirmar exclusão" : "Excluir conversa"}
                  onClick={() => {
                    if (!menu.confirmDelete) {
                      setMenu({ ...menu, confirmDelete: true });
                      return;
                    }
                    runMenuAction(() => void onDeleteSession(menu.item));
                  }}
                />
              </div>
            </>,
            document.body,
          )
        : null}
    </motion.aside>
    {open ? <SidebarResizer width={width} onChange={onWidthChange} /> : null}
    </>
  );
}
