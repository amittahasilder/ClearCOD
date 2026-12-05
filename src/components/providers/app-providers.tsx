"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import {
  getDefaultLocale,
  getDictionary,
  isSupportedLocale,
  LOCALE_COOKIE_KEY,
  LOCALE_STORAGE_KEY,
  type AppLocale,
  type TranslationDictionary,
} from "@/lib/i18n";
import {
  getDefaultThemeMode,
  isThemeMode,
  resolveTheme,
  THEME_STORAGE_KEY,
  type ResolvedTheme,
  type ThemeMode,
} from "@/lib/theme/config";

export type ToastVariant = "success" | "error" | "warning" | "info";

interface ToastItem {
  readonly id: number;
  readonly message: string;
  readonly variant: ToastVariant;
}

export interface ConfirmOptions {
  readonly title: string;
  readonly description: string;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  readonly destructive?: boolean;
}

interface PendingConfirm {
  readonly options: ConfirmOptions;
  readonly resolve: (accepted: boolean) => void;
}

interface AppPreferencesContextValue {
  readonly themeMode: ThemeMode;
  readonly resolvedTheme: ResolvedTheme;
  readonly setThemeMode: (mode: ThemeMode) => void;
  readonly locale: AppLocale;
  readonly setLocale: (locale: AppLocale) => void;
  readonly t: TranslationDictionary;
  readonly toast: (message: string, variant?: ToastVariant) => void;
  readonly confirm: (options: ConfirmOptions) => Promise<boolean>;
  readonly commandPaletteOpen: boolean;
  readonly setCommandPaletteOpen: (open: boolean) => void;
  readonly openCommandPalette: () => void;
}

const AppPreferencesContext = createContext<AppPreferencesContextValue | null>(
  null,
);

const PREF_EVENT = "clearcod:preferences-changed";

function subscribePreferences(callback: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  window.addEventListener("storage", callback);
  window.addEventListener(PREF_EVENT, callback);
  media.addEventListener("change", callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(PREF_EVENT, callback);
    media.removeEventListener("change", callback);
  };
}

function readThemeSnapshot(): ThemeMode {
  if (typeof window === "undefined") {
    return getDefaultThemeMode();
  }
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (isThemeMode(raw)) {
      return raw;
    }
  } catch {
    // Ignore storage restrictions
  }
  return getDefaultThemeMode();
}

function readPrefersDarkSnapshot(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function readLocaleSnapshot(): AppLocale {
  if (typeof window === "undefined") {
    return getDefaultLocale();
  }
  try {
    const raw = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (isSupportedLocale(raw)) {
      return raw;
    }
  } catch {
    // Ignore storage restrictions
  }
  return getDefaultLocale();
}

export function AppProviders({ children }: { readonly children: ReactNode }) {
  const themeMode = useSyncExternalStore(
    subscribePreferences,
    readThemeSnapshot,
    getDefaultThemeMode,
  );
  const prefersDark = useSyncExternalStore(
    subscribePreferences,
    readPrefersDarkSnapshot,
    () => false,
  );
  const locale = useSyncExternalStore(
    subscribePreferences,
    readLocaleSnapshot,
    getDefaultLocale,
  );

  const resolvedTheme: ResolvedTheme = resolveTheme(themeMode, prefersDark);

  const [toasts, setToasts] = useState<readonly ToastItem[]>([]);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(
    null,
  );
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);

  const toastCounterRef = useRef(0);
  const confirmButtonRef = useRef<HTMLButtonElement>(null);

  // Sync DOM attributes with external theme & locale stores (no setState inside effect)
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", resolvedTheme === "dark");
    root.dataset.theme = themeMode;
    root.style.colorScheme = resolvedTheme;
  }, [themeMode, resolvedTheme]);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  // Global Ctrl+K / Cmd+K shortcut for Command Palette
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Escape key & focus for Confirmation Dialog
  useEffect(() => {
    if (!pendingConfirm) return;
    confirmButtonRef.current?.focus();
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        pendingConfirm?.resolve(false);
        setPendingConfirm(null);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [pendingConfirm]);

  const setThemeMode = useCallback((mode: ThemeMode) => {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch {
      // Ignore storage restrictions
    }
    window.dispatchEvent(new Event(PREF_EVENT));
  }, []);

  const setLocale = useCallback((nextLocale: AppLocale) => {
    if (typeof document !== "undefined") {
      document.cookie = `${LOCALE_COOKIE_KEY}=${encodeURIComponent(nextLocale)}; path=/; max-age=31536000; samesite=lax`;
    }
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, nextLocale);
    } catch {
      // Ignore storage restrictions
    }
    window.dispatchEvent(new Event(PREF_EVENT));
  }, []);

  const toast = useCallback((message: string, variant: ToastVariant = "info") => {
    const id = ++toastCounterRef.current;
    setToasts((prev) => [...prev.slice(-3), { id, message, variant }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 4200);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const confirm = useCallback((options: ConfirmOptions): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      setPendingConfirm({ options, resolve });
    });
  }, []);

  const openCommandPalette = useCallback(() => {
    setCommandPaletteOpen(true);
  }, []);

  const t = useMemo(() => getDictionary(locale), [locale]);

  const value = useMemo<AppPreferencesContextValue>(
    () => ({
      themeMode,
      resolvedTheme,
      setThemeMode,
      locale,
      setLocale,
      t,
      toast,
      confirm,
      commandPaletteOpen,
      setCommandPaletteOpen,
      openCommandPalette,
    }),
    [
      themeMode,
      resolvedTheme,
      setThemeMode,
      locale,
      setLocale,
      t,
      toast,
      confirm,
      commandPaletteOpen,
      openCommandPalette,
    ],
  );

  return (
    <AppPreferencesContext.Provider value={value}>
      {children}

      {/* Accessible Toast Notification Region */}
      <div
        aria-live="polite"
        aria-atomic="false"
        className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-full max-w-sm flex-col gap-2"
      >
        {toasts.map((item) => {
          const variantClass =
            item.variant === "success"
              ? "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-500/40 dark:bg-[#0D1B30] dark:text-emerald-200"
              : item.variant === "error"
                ? "border-red-300 bg-red-50 text-red-900 dark:border-red-500/40 dark:bg-[#0D1B30] dark:text-red-200"
                : item.variant === "warning"
                  ? "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-500/40 dark:bg-[#0D1B30] dark:text-amber-200"
                  : "border-slate-300 bg-white text-[#0B1B34] dark:border-slate-700 dark:bg-[#0D1B30] dark:text-slate-100";

          return (
            <div
              key={item.id}
              role="status"
              className={`pointer-events-auto flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-sm shadow-lg ${variantClass}`}
            >
              <p className="leading-5 font-medium">{item.message}</p>
              <button
                type="button"
                onClick={() => dismissToast(item.id)}
                aria-label={t.common.close}
                className="shrink-0 rounded-md p-1 opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M4 4L12 12M12 4L4 12"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>
          );
        })}
      </div>

      {/* Reusable Accessible Confirmation Dialog */}
      {pendingConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
          onClick={() => {
            pendingConfirm.resolve(false);
            setPendingConfirm(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-dialog-title"
            aria-describedby="confirm-dialog-desc"
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-700 dark:bg-[#0D1B30]"
            onClick={(event) => event.stopPropagation()}
          >
            <h2
              id="confirm-dialog-title"
              className="text-base font-semibold text-[#0B1B34] dark:text-white"
            >
              {pendingConfirm.options.title}
            </h2>
            <p
              id="confirm-dialog-desc"
              className="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300"
            >
              {pendingConfirm.options.description}
            </p>
            <div className="mt-6 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => {
                  pendingConfirm.resolve(false);
                  setPendingConfirm(null);
                }}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-[#0B1B34] transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {pendingConfirm.options.cancelLabel ?? t.common.cancel}
              </button>
              <button
                ref={confirmButtonRef}
                type="button"
                onClick={() => {
                  pendingConfirm.resolve(true);
                  setPendingConfirm(null);
                }}
                className={`rounded-lg px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] ${
                  pendingConfirm.options.destructive
                    ? "bg-red-600 hover:bg-red-700"
                    : "bg-[#1D4ED8] hover:bg-[#1E40AF]"
                }`}
              >
                {pendingConfirm.options.confirmLabel ?? t.common.confirm}
              </button>
            </div>
          </div>
        </div>
      )}
    </AppPreferencesContext.Provider>
  );
}

export function useAppPreferences(): AppPreferencesContextValue {
  const ctx = useContext(AppPreferencesContext);
  if (!ctx) {
    throw new Error("useAppPreferences must be used within AppProviders.");
  }
  return ctx;
}
