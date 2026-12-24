'use strict';

/**
 * Posição da pílula do Hey Jarvis (pedido do usuário em 2026-12-21).
 *
 * Seis posições na tela: central superior/inferior e os quatro cantos.
 * Padrão: central superior (como nasceu o projeto).
 *
 * Núcleo puro, sem Electron/DOM: só mapeia posição -> alinhamento,
 * direção de abertura do painel e coordenadas dentro da área útil.
 * Quem aplica é cada plataforma (janela Electron, HTML, mobile depois),
 * então a regra fica igual em todas — open source e multiplataforma.
 */

(function () {
'use strict';

const DEFAULT_POSITION = 'top-center';
const DEFAULT_MARGIN = 8;

const POSITIONS = [
  { id: 'top-left', label: 'Esquerda superior', vertical: 'top', horizontal: 'left' },
  { id: 'top-center', label: 'Central superior', vertical: 'top', horizontal: 'center' },
  { id: 'top-right', label: 'Direita superior', vertical: 'top', horizontal: 'right' },
  { id: 'bottom-left', label: 'Esquerda inferior', vertical: 'bottom', horizontal: 'left' },
  { id: 'bottom-center', label: 'Central inferior', vertical: 'bottom', horizontal: 'center' },
  { id: 'bottom-right', label: 'Direita inferior', vertical: 'bottom', horizontal: 'right' },
];

/** Aceita só ids conhecidos; qualquer outra coisa cai no padrão. */
function normalizePosition(value) {
  return POSITIONS.some((p) => p.id === value) ? value : DEFAULT_POSITION;
}

/**
 * describePosition(id) -> { id, label, vertical, horizontal,
 *   panelDirection: 'down'|'up', alignItems: 'flex-start'|'center'|'flex-end' }
 * No topo o painel abre para baixo; embaixo, abre para cima (a pílula
 * fica encostada na borda escolhida e o painel cresce para dentro).
 */
function describePosition(value) {
  const pos = POSITIONS.find((p) => p.id === normalizePosition(value));
  return {
    ...pos,
    panelDirection: pos.vertical === 'top' ? 'down' : 'up',
    alignItems: pos.horizontal === 'left' ? 'flex-start'
      : pos.horizontal === 'right' ? 'flex-end' : 'center',
  };
}

/** Classe CSS da posição (mesma convenção no app e no HTML testável). */
function positionClass(value) {
  return `pos-${normalizePosition(value)}`;
}

/**
 * computeBounds(workArea, size, position, margin?) -> { x, y, width, height }
 * workArea: área útil da tela { x, y, width, height } (sem barra de
 * tarefas/dock). A janela fica encostada na borda escolhida, com margem,
 * e nunca sai da área útil: se o tamanho passar da área, é limitado a ela.
 */
function computeBounds(workArea, size, position, margin) {
  const area = workArea || {};
  const ax = Number(area.x) || 0;
  const ay = Number(area.y) || 0;
  const aw = Math.max(0, Number(area.width) || 0);
  const ah = Math.max(0, Number(area.height) || 0);
  const m = Math.max(0, margin === undefined ? DEFAULT_MARGIN : Number(margin) || 0);
  const width = Math.min(Math.max(0, Number(size && size.width) || 0), aw);
  const height = Math.min(Math.max(0, Number(size && size.height) || 0), ah);
  const { vertical, horizontal } = describePosition(position);

  let x;
  if (horizontal === 'left') x = ax + m;
  else if (horizontal === 'right') x = ax + aw - width - m;
  else x = ax + (aw - width) / 2;

  let y = vertical === 'top' ? ay + m : ay + ah - height - m;

  // Nunca fora da área útil (margem maior que o espaço livre, telas pequenas).
  x = Math.min(Math.max(x, ax), ax + Math.max(0, aw - width));
  y = Math.min(Math.max(y, ay), ay + Math.max(0, ah - height));

  return { x: Math.round(x), y: Math.round(y), width, height };
}

const api = {
  POSITIONS,
  DEFAULT_POSITION,
  DEFAULT_MARGIN,
  normalizePosition,
  describePosition,
  positionClass,
  computeBounds,
};

if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') window.HeyJarvisPosition = api;
})();
