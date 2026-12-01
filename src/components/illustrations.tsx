/**
 * Ilustrações vetoriais do MicaHub.
 *
 * Traço fino sobre o charcoal, com o verde da marca como único acento — a
 * mesma linguagem dos ícones Lucide, para não competir com eles. Todas usam
 * `currentColor` + classes de tema, então acompanham a paleta sem valores
 * duplicados.
 */

/** Composição da tela inicial: superfícies empilhadas e nós conectados. */
export function WelcomeArt({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 220 128"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      {/* Arcos de fundo (Haikei): profundidade sem peso visual. */}
      <g stroke="currentColor" strokeWidth="1" opacity="0.28">
        <path d="M110 118c0-34 26-60 60-60" />
        <path d="M110 118c0-22 16-40 38-42" opacity="0.6" />
      </g>

      {/* Cartões empilhados: histórico/conversas. */}
      <g
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="26" y="46" width="72" height="46" rx="7" opacity="0.35" />
        <rect x="36" y="36" width="72" height="46" rx="7" opacity="0.55" />
        <rect x="46" y="26" width="72" height="46" rx="7" />
        <path d="M57 40h30M57 48h44M57 56h22" opacity="0.5" />
      </g>

      {/* Terminal em execução, com o cursor piscando. */}
      <g
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="132" y="52" width="62" height="44" rx="7" />
        <path d="M132 64h62" opacity="0.5" />
        <path d="M144 74l5 4-5 4" />
        <path d="M155 82h13" className="animate-caret-blink" />
      </g>

      {/* Nós do grafo: o agente conectando partes do projeto. */}
      <g className="text-accent" fill="currentColor">
        <circle cx="126" cy="32" r="3" />
        <circle cx="160" cy="22" r="2" className="animate-pulse-soft" />
        <circle cx="188" cy="40" r="2.5" opacity="0.6" />
      </g>
      <g
        stroke="currentColor"
        strokeWidth="1"
        strokeDasharray="2 4"
        className="text-accent"
        opacity="0.45"
      >
        <path d="M126 32c12-6 22-8 34-10" />
        <path d="M129 34c18 4 34 2 56 4" />
      </g>
    </svg>
  );
}

/**
 * Fundo decorativo da tela inicial: halo verde, grade pontilhada e ondas.
 *
 * O SVG preenche o container com `preserveAspectRatio="none"` e os traços usam
 * `non-scaling-stroke`, então nada é recortado pela proporção da janela; a
 * máscara vertical dissolve o desenho no fim em vez de cortá-lo numa borda.
 */
export function WelcomeBackdrop({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 1200 640"
      fill="none"
      aria-hidden="true"
      className={className}
      preserveAspectRatio="none"
    >
      <defs>
        <radialGradient id="welcome-halo" cx="50%" cy="0%" r="70%">
          <stop stopColor="#6EE7A0" stopOpacity="0.15" />
          <stop offset="1" stopColor="#6EE7A0" stopOpacity="0" />
        </radialGradient>
        <pattern
          id="welcome-dots"
          width="24"
          height="24"
          patternUnits="userSpaceOnUse"
        >
          <circle cx="1.5" cy="1.5" r="1.1" fill="#FFFFFF" />
        </pattern>
        <linearGradient id="welcome-fade" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#FFFFFF" stopOpacity="0.9" />
          <stop offset="0.45" stopColor="#FFFFFF" stopOpacity="0.4" />
          <stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
        <mask id="welcome-mask">
          <rect width="1200" height="640" fill="url(#welcome-fade)" />
        </mask>
      </defs>

      <rect width="1200" height="640" fill="url(#welcome-halo)" />
      <rect
        width="1200"
        height="640"
        fill="url(#welcome-dots)"
        opacity="0.05"
        mask="url(#welcome-mask)"
      />

      {/* As curvas nascem e morrem fora do quadro: nenhuma ponta aparece. */}
      <g
        stroke="currentColor"
        strokeWidth="1"
        vectorEffect="non-scaling-stroke"
        opacity="0.18"
        mask="url(#welcome-mask)"
      >
        <path d="M-120 420C60 350 240 350 420 420s360 70 540 0 360-70 540 0" />
        <path
          d="M-120 480C60 410 240 410 420 480s360 70 540 0 360-70 540 0"
          opacity="0.6"
        />
      </g>
    </svg>
  );
}

/** Histórico vazio: cartões de conversa ainda por nascer. */
export function EmptyHistoryArt({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 120 84"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <g
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="16" y="20" width="66" height="44" rx="6" opacity="0.4" />
        <path d="M26 34h28M26 43h40M26 52h18" opacity="0.55" />
        <path d="M92 26v14M85 33h14" className="text-accent" />
      </g>
      <g className="text-accent" fill="currentColor">
        <circle cx="99" cy="52" r="2.4" opacity="0.7" />
        <circle cx="92" cy="60" r="1.6" opacity="0.4" />
      </g>
    </svg>
  );
}

/** Atividade vazia: terminal ocioso esperando a primeira ferramenta. */
export function EmptyActivityArt({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 120 84"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <g
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="22" y="22" width="66" height="42" rx="6" />
        <path d="M22 32h66" opacity="0.45" />
        <path d="M33 42l5 4-5 4" />
        <path d="M44 50h12" opacity="0.5" />
        <path d="M94 22l10 10M104 22l-10 10" className="text-accent" opacity="0.75" />
      </g>
      <g className="text-accent" fill="currentColor">
        <circle cx="30" cy="27" r="1.5" opacity="0.55" />
        <circle cx="36" cy="27" r="1.5" opacity="0.35" />
      </g>
    </svg>
  );
}
