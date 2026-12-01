/** Tempo relativo curto em pt-BR para listas de histórico. */
export function relativeTime(value: number) {
  if (!value) return "";
  const diff = Date.now() - value;
  if (diff < 60_000) return "agora";
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.round(hours / 24);
  if (days === 1) return "ontem";
  if (days < 7) return `${days} dias`;
  return new Date(value).toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
  });
}
