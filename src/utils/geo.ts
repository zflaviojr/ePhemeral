// Utilitários de geolocalização: distância, estabilização da posição do GPS e alcance das salas.

export type GeoFix = { lat: number; lng: number; accuracy?: number; approx?: boolean };

// Raio de jitter mínimo: abaixo disso, variações são ruído (o GPS raramente é melhor que ~8 m).
const MIN_NOISE_M = 8;
// Fração de cada leitura que entra quando a pessoa está parada (suaviza sem travar).
const SETTLE_ALPHA = 0.2;
// Tolerância máxima somada ao raio por causa da imprecisão do GPS.
const MAX_ACCURACY_TOLERANCE_M = 20;

export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Evita que a posição "dance" quando a pessoa está parada.
 * - Se a nova leitura cai dentro do erro do GPS, a posição anterior só se aproxima dela (EMA leve).
 * - Se a pessoa realmente se moveu além do erro, a nova leitura é adotada de uma vez.
 */
export function stabilizeFix(prev: GeoFix | null, next: GeoFix): GeoFix {
  if (!prev || prev.approx) return next;

  const d = haversineMeters(prev.lat, prev.lng, next.lat, next.lng);
  const noise = Math.max(next.accuracy ?? 0, prev.accuracy ?? 0, MIN_NOISE_M);

  if (d <= noise) {
    return {
      lat: prev.lat + (next.lat - prev.lat) * SETTLE_ALPHA,
      lng: prev.lng + (next.lng - prev.lng) * SETTLE_ALPHA,
      accuracy: next.accuracy ?? prev.accuracy,
      approx: false,
    };
  }
  return next;
}

/**
 * A sala aparece se a distância até ela for menor ou igual ao raio definido na criação,
 * somada a uma tolerância pela imprecisão do GPS (limitada, para não liberar salas longe demais).
 */
export function isWithinRoomRange(loc: GeoFix, roomLat: number, roomLng: number, radiusM: number): boolean {
  const d = haversineMeters(loc.lat, loc.lng, roomLat, roomLng);
  const tolerance = Math.min(loc.accuracy ?? 0, MAX_ACCURACY_TOLERANCE_M);
  return d <= radiusM + tolerance;
}
