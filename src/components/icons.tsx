import type { SVGProps } from "react";
import {
  Activity,
  ArrowUp,
  Braces,
  Paperclip,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  FileText,
  Folder,
  Layers,
  LoaderCircle,
  MessagesSquare,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Square,
  SquareTerminal,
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

/** Marca do MicaHub: losango em gradiente sutil. */
export function BrandMark({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <rect
        x="10"
        y="1.6"
        width="11.9"
        height="11.9"
        rx="3"
        transform="rotate(45 10 1.6)"
        fill="url(#brand-fill)"
      />
      <defs>
        <linearGradient
          id="brand-fill"
          x1="4"
          y1="3"
          x2="16"
          y2="17"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#8FF3BC" />
          <stop offset="1" stopColor="#4FB980" />
        </linearGradient>
      </defs>
    </svg>
  );
}
