/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        /* Charcoal: base neutra e quente, nunca preto absoluto. */
        ink: {
          950: "#0D0D0C",
          900: "#141413",
          850: "#191918",
          800: "#1F1F1D",
          750: "#262624",
          700: "#2E2E2B",
          600: "#3A3A36",
          500: "#4A4A45",
          400: "#5C5C56",
        },
        mist: {
          100: "#F4F2EE",
          200: "#DCD9D3",
          300: "#B5B2AA",
          400: "#928F87",
          500: "#7A7770",
        },
        accent: {
          DEFAULT: "#6EE7A0",
          soft: "#16281E",
          strong: "#8FF3BC",
          dim: "#3E8F63",
        },
      },
      fontFamily: {
        sans: [
          "Inter",
          "Segoe UI Variable Text",
          "Segoe UI",
          "system-ui",
          "-apple-system",
          "sans-serif",
        ],
        mono: ["Cascadia Code", "JetBrains Mono", "Consolas", "monospace"],
      },
      fontSize: {
        "2xs": ["11px", "16px"],
      },
      borderRadius: {
        panel: "12px",
        card: "14px",
        composer: "18px",
      },
      boxShadow: {
        pop: "0 16px 44px rgba(0, 0, 0, 0.55)",
        composer:
          "0 1px 0 rgba(255, 255, 255, 0.04) inset, 0 12px 32px rgba(0, 0, 0, 0.35)",
      },
      keyframes: {
        "pulse-soft": {
          "0%, 100%": { opacity: "1" },
          "50%": { opacity: "0.35" },
        },
        "caret-blink": {
          "0%, 45%": { opacity: "1" },
          "50%, 95%": { opacity: "0" },
        },
        "dot-bounce": {
          "0%, 80%, 100%": { opacity: "0.25", transform: "translateY(0)" },
          "40%": { opacity: "1", transform: "translateY(-3px)" },
        },
        "check-pop": {
          "0%": { opacity: "0", transform: "scale(0.6)" },
          "60%": { opacity: "1", transform: "scale(1.12)" },
          "100%": { opacity: "1", transform: "scale(1)" },
        },
        "spin-slow": {
          to: { transform: "rotate(360deg)" },
        },
        float: {
          "0%, 100%": { transform: "translateY(0)" },
          "50%": { transform: "translateY(-4px)" },
        },
      },
      animation: {
        "pulse-soft": "pulse-soft 1.6s ease-in-out infinite",
        "caret-blink": "caret-blink 1s step-end infinite",
        "dot-bounce": "dot-bounce 1.1s ease-in-out infinite",
        "check-pop": "check-pop 260ms ease-out",
        "spin-slow": "spin-slow 900ms linear infinite",
        float: "float 9s ease-in-out infinite",
      },
    },
  },
  plugins: [],
};
