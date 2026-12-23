'use strict';

// Células geográficas para a descoberta: a lista de salas é enviada só às células vizinhas do usuário,
// em vez de a todos os sockets. Célula = grade de 0,05° (≈ 5 km). O cliente usa a mesma regra (src/utils/geo.ts).
const GEO_STEP = 0.05;
const GLOBAL_CELL = 'g';        // salas sem coordenadas: todos as recebem
const ALL_CHANNEL = 'all';      // usuário com localização aproximada (IP): recebe todas as salas, como antes

function cellOf(lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return GLOBAL_CELL;
  return `${Math.floor(lat / GEO_STEP)}:${Math.floor(lng / GEO_STEP)}`;
}

// Célula do usuário e as 8 vizinhas (raio mínimo de ≈ 5 km), mais a global.
function cellsAround(lat, lng) {
  const i = Math.floor(lat / GEO_STEP);
  const j = Math.floor(lng / GEO_STEP);
  const cells = [];
  for (let di = -1; di <= 1; di++) {
    for (let dj = -1; dj <= 1; dj++) cells.push(`${i + di}:${j + dj}`);
  }
  cells.push(GLOBAL_CELL);
  return cells;
}

module.exports = { GEO_STEP, GLOBAL_CELL, ALL_CHANNEL, cellOf, cellsAround };
