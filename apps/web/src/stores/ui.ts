import { create } from 'zustand';
import type { ThemeMode } from '@/design/tokens';

const THEME_STORAGE_KEY = 'atlas.ui.theme';

function readInitialTheme(): ThemeMode {
  try {
    const saved = globalThis.localStorage?.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // 隐私模式或测试环境忽略存储读取失败
  }
  return 'light';
}

function persistTheme(theme: ThemeMode): void {
  try {
    globalThis.localStorage?.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // 忽略写入异常
  }
}

interface UiState {
  sidebarCollapsed: boolean;
  theme: ThemeMode;
  toggleSidebar: () => void;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
}

export const useUiStore = create<UiState>((set) => ({
  sidebarCollapsed: false,
  theme: readInitialTheme(),
  toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
  setTheme: (theme) => {
    persistTheme(theme);
    set({ theme });
  },
  toggleTheme: () =>
    set((state) => {
      const next: ThemeMode = state.theme === 'dark' ? 'light' : 'dark';
      persistTheme(next);
      return { theme: next };
    }),
}));
