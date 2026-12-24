import { useCallback, useEffect, useRef } from 'react';
import { useEphemeralStore } from './useEphemeralStore';
import { stabilizeFix } from '../utils/geo';

// Observa a localização enquanto o usuário estiver logado. Fica no App (não na Discovery),
// assim a posição continua atualizada dentro da sala, onde a Discovery não está montada.
const LAST_LOC_KEY = 'ephemeral-last-location';
const LAST_LOC_MAX_AGE = 2 * 60 * 60 * 1000;
const GOOD_ACCURACY_M = 100;
const IP_DELAY_MS = 20000;
const FRESH_GPS_MS = 60 * 1000;

const fetchIPLocation = async (): Promise<{ lat: number; lng: number } | null> => {
  const sources: Array<() => Promise<{ latitude?: string | number; longitude?: string | number }>> = [
    () => fetch('https://get.geojs.io/v1/ip/geo.json').then(r => r.json()),
    () => fetch('https://ipapi.co/json/').then(r => r.json()),
  ];
  for (const load of sources) {
    try {
      const d = await load();
      const lat = Number(d.latitude);
      const lng = Number(d.longitude);
      if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
    } catch {
      // Tenta a próxima fonte.
    }
  }
  return null;
};

const fallbackToIP = async () => {
  const cur = useEphemeralStore.getState().location;
  if (cur && !cur.approx) return; // Já há posição precisa: não troca por IP.
  const ip = await fetchIPLocation();
  const after = useEphemeralStore.getState().location;
  if (after && !after.approx) return;
  if (ip) {
    useEphemeralStore.getState().setLocation({ ...ip, approx: true });
  } else {
    useEphemeralStore.getState().setLocationError('Localização indisponível');
  }
};

export function useLocationWatch(enabled: boolean): void {
  const watchIdRef = useRef<number | null>(null);
  const ipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastGpsAtRef = useRef<number>(0);

  const stopWatch = useCallback(() => {
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    if (ipTimerRef.current) {
      clearTimeout(ipTimerRef.current);
      ipTimerRef.current = null;
    }
  }, []);

  const requestLocation = useCallback(() => {
    const store = useEphemeralStore.getState();
    const setLocation = store.setLocation;
    const setLocationError = store.setLocationError;
    const currentLocation = () => useEphemeralStore.getState().location;

    if (!('geolocation' in navigator)) {
      setLocationError('Não suportada pelo navegador');
      void fallbackToIP();
      return;
    }
    stopWatch();
    setLocationError('Obtendo GPS...');

    // Mostra a última posição precisa (recente) enquanto o GPS não responde.
    if (!currentLocation()) {
      try {
        const saved = JSON.parse(localStorage.getItem(LAST_LOC_KEY) ?? 'null');
        if (saved && Date.now() - saved.at < LAST_LOC_MAX_AGE) {
          setLocation({ lat: saved.lat, lng: saved.lng, accuracy: saved.accuracy, approx: false });
        }
      } catch {
        // Dado inválido no storage: ignora.
      }
    }

    const hasFreshGps = () => Date.now() - lastGpsAtRef.current < FRESH_GPS_MS;

    const onFix = (pos: GeolocationPosition) => {
      const { latitude: lat, longitude: lng, accuracy } = pos.coords;
      const cur = currentLocation();
      // Aceita a leitura se não há posição, se a atual é IP, se esta é igual ou mais precisa, ou se a atual está velha.
      const better = !cur || cur.approx || accuracy <= (cur.accuracy ?? Infinity) || !hasFreshGps();
      if (!better) return;
      lastGpsAtRef.current = Date.now();
      // Estabiliza o ponto: leituras dentro do erro do GPS não deslocam a posição exibida.
      const stable = stabilizeFix(cur && !cur.approx ? cur : null, { lat, lng, accuracy, approx: false });
      setLocation({ lat: stable.lat, lng: stable.lng, accuracy: stable.accuracy, approx: false });
      setLocationError(null);
      if (ipTimerRef.current) {
        clearTimeout(ipTimerRef.current);
        ipTimerRef.current = null;
      }
      if (accuracy <= GOOD_ACCURACY_M) {
        localStorage.setItem(LAST_LOC_KEY, JSON.stringify({ lat, lng, accuracy, at: Date.now() }));
      }
    };

    const onError = (err: GeolocationPositionError) => {
      console.error('Localização falhou:', err.code, err.message);
      if (err.code === 1) {
        // Permissão negada: para de observar e usa IP como aproximação.
        stopWatch();
        setLocationError('Permissão negada. Libere a localização nas configurações do navegador e toque em ↺');
        void fallbackToIP();
        return;
      }
      // Sem sinal ou tempo esgotado: continua observando e usa IP se o GPS não responder a tempo.
      setLocationError(err.code === 3 ? 'GPS sem resposta' : 'GPS indisponível');
      if (!ipTimerRef.current && !hasFreshGps()) {
        ipTimerRef.current = setTimeout(() => { ipTimerRef.current = null; void fallbackToIP(); }, IP_DELAY_MS);
      }
    };

    watchIdRef.current = navigator.geolocation.watchPosition(onFix, onError, {
      enableHighAccuracy: true,
      timeout: 30000,
      maximumAge: 15000,
    });
    if (!hasFreshGps()) {
      ipTimerRef.current = setTimeout(() => { ipTimerRef.current = null; void fallbackToIP(); }, IP_DELAY_MS);
    }
  }, [stopWatch]);

  useEffect(() => {
    if (!enabled) return;
    useEphemeralStore.setState({ retryLocation: requestLocation });
    requestLocation();
    return () => stopWatch();
  }, [enabled, requestLocation, stopWatch]);
}
