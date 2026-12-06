import type { SVGProps } from "react";
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Braces,
  Paperclip,
  Pin,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  FileText,
  Folder,
  Layers,
  LoaderCircle,
  Ellipsis,
  Eye,
  EyeOff,
  Maximize2,
  MessagesSquare,
  Minimize2,
  Monitor,
  MonitorPlay,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Settings2,
  Sparkles,
  ExternalLink,
  Smartphone,
  Square,
  Star,
  SquareTerminal,
  Tag,
  Trash2,
  ChartColumn,
  Columns2,
  TriangleExclamationPoint,
  Wrench,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";

/**
 * Ícones do produto: Lucide como base, com um único ponto de troca.
 *
 * Os componentes consomem nomes semânticos (`folder`, `activity`…), então a
 * biblioteca pode ser substituída aqui sem tocar nas telas.
 */
const ICONS: Record<string, LucideIcon> = {
  chat: MessagesSquare,
  plus: Plus,
  activity: Activity,
  search: Search,
  folder: Folder,
  "chevron-down": ChevronDown,
  "chevron-right": ChevronRight,
  "arrow-up": ArrowUp,
  "arrow-down": ArrowDown,
  pin: Pin,
  preview: MonitorPlay,
  monitor: Monitor,
  phone: Smartphone,
  reload: RotateCw,
  external: ExternalLink,
  expand: Maximize2,
  collapse: Minimize2,
  stop: Square,
  check: Check,
  spark: Sparkles,
  clock: Clock,
  file: FileText,
  terminal: SquareTerminal,
  refresh: RefreshCw,
  close: X,
  bolt: Zap,
  code: Braces,
  attach: Paperclip,
  layers: Layers,
  warning: TriangleExclamationPoint,
  dot: Circle,
  tools: Wrench,
  spinner: LoaderCircle,
  "panel-close": PanelRightClose,
  "panel-open": PanelRightOpen,
  usage: ChartColumn,
  settings: Settings2,
  split: Columns2,
  more: Ellipsis,
  pencil: Pencil,
  trash: Trash2,
  tag: Tag,
  star: Star,
  eye: Eye,
  "eye-off": EyeOff,
};

export type IconName = keyof typeof ICONS;

export function Icon({
  name,
  size = 15,
  strokeWidth = 1.75,
  className,
  ...rest
}: {
  name: IconName;
  size?: number;
  strokeWidth?: number;
  className?: string;
} & Omit<SVGProps<SVGSVGElement>, "name" | "ref">) {
  const Glyph = ICONS[name];
  return (
    <Glyph
      size={size}
      strokeWidth={strokeWidth}
      className={className}
      aria-hidden="true"
      {...rest}
    />
  );
}

/**
 * Marca do MicaHub: a logo do aplicativo (`public/logo-micahub.png`), recortada
 * em quadrado transparente. É a mesma arte do ícone da janela.
 */
export function BrandMark({ size = 18 }: { size?: number }) {
  return (
    <img
      src="/logo-micahub.png"
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
      className="select-none object-contain"
    />
  );
}
