// Modo escuro: a escolha fica salva no navegador e é aplicada ao abrir o app.
const DARK_MODE_KEY = 'ephemeral-dark-mode';

export const getStoredDarkMode = (): boolean => {
  try {
    return localStorage.getItem(DARK_MODE_KEY) === 'true';
  } catch {
    return false;
  }
};

export const applyDarkMode = (on: boolean) => {
  document.documentElement.setAttribute('data-theme', on ? 'dark' : 'light');
  try {
    localStorage.setItem(DARK_MODE_KEY, String(on));
  } catch {
    // Sem armazenamento disponível, a escolha vale só para esta sessão.
  }
};

export const applyStoredDarkMode = () => applyDarkMode(getStoredDarkMode());
