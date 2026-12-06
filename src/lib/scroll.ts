/**
 * Acompanhamento da rolagem da conversa.
 *
 * O estado "seguir o fim" é do usuário, não da posição: só uma rolagem para
 * cima desliga o acompanhamento, e voltar ao fim religa. Medir a distância a
 * cada evento de `scroll` errava o alvo — o conteúdo cresce entre o pedido de
 * rolagem e o evento, a distância dava "longe do fim" e a conversa parava de
 * acompanhar sozinha.
 */

/** Distância do fim (px) até a qual a conversa é considerada "no fim". */
export const STICK_DISTANCE = 80;

/** Distância a partir da qual o atalho de ir ao fim aparece. */
export const JUMP_DISTANCE = 220;

export type ScrollBox = {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
};

/** Distância entre a posição atual da rolagem e o fim do conteúdo. */
export function distanceToEnd(node: ScrollBox) {
  return node.scrollHeight - node.scrollTop - node.clientHeight;
}

/**
 * Novo estado de acompanhamento a partir de um evento de rolagem.
 *
 * `movedUp` é o que o usuário fez (subiu a conversa); `distance` só serve
 * para religar o acompanhamento quando ele volta ao fim. Conteúdo que cresce
 * não muda o estado: quem decide é o gesto, não a medida.
 */
export function nextFollow(
  follow: boolean,
  change: { movedUp: boolean; distance: number },
  stick = STICK_DISTANCE,
): boolean {
  // Perto do fim é "no fim": conteúdo que encolhe (bloco fechando) clampa a
  // rolagem para cima e não pode ser confundido com o usuário indo embora.
  if (change.distance <= stick) return true;
  if (change.movedUp) return false;
  return follow;
}

/**
 * O atalho de ir ao fim aparece com histerese: precisa subir de verdade para
 * aparecer e basta voltar ao fim para sumir.
 */
export function nextShowJump(
  shown: boolean,
  distance: number,
  stick = STICK_DISTANCE,
  jump = JUMP_DISTANCE,
): boolean {
  return shown ? distance > stick : distance > jump;
}
