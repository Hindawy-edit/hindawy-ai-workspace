import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { apiClient, ApiClientError, type Bootstrap } from "./api";
import type { AgentEvent } from "../../shared/types";

type Lang = "en" | "ar";
type Theme = "dark" | "light";

interface Toast {
  id: string;
  message: string;
  tone: "ok" | "err" | "info";
}

interface AppState {
  bootstrap: Bootstrap | null;
  loading: boolean;
  error: string | null;
  authRequired: boolean;
  signIn: (passcode: string) => Promise<void>;
  signOut: () => Promise<void>;
  reload: () => Promise<void>;
  lang: Lang;
  setLang: (lang: Lang) => void;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  toasts: Toast[];
  toast: (message: string, tone?: Toast["tone"]) => void;
  dismissToast: (id: string) => void;
  activeProjectId: string | null;
  setActiveProjectId: (id: string | null) => void;
}

const AppContext = createContext<AppState | null>(null);

const EN: Record<string, string> = {};
const AR: Record<string, string> = {};

export function AppProvider({ children }: { children: ReactNode }) {
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lang, setLangState] = useState<Lang>((localStorage.getItem("hw.lang") as Lang) ?? "en");
  const [theme, setThemeState] = useState<Theme>((localStorage.getItem("hw.theme") as Theme) ?? "dark");
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [authRequired, setAuthRequired] = useState(false);

  const reload = useCallback(async () => {
    try {
      setError(null);
      const data = await apiClient.bootstrap();
      setBootstrap(data);
      if (!activeProjectId && data.projects.length) setActiveProjectId(data.projects[0].id);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        setAuthRequired(true);
        setBootstrap(null);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setLoading(false);
    }
  }, [activeProjectId]);

  const signIn = useCallback(
    async (passcode: string) => {
      await apiClient.login(passcode);
      setAuthRequired(false);
      setLoading(true);
      await reload();
    },
    [reload],
  );

  const signOut = useCallback(async () => {
    await apiClient.logout().catch(() => undefined);
    setBootstrap(null);
    setAuthRequired(true);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
    localStorage.setItem("hw.theme", theme);
    localStorage.setItem("hw.lang", lang);
  }, [theme, lang]);

  const toast = useCallback((message: string, tone: Toast["tone"] = "info") => {
    const id = crypto.randomUUID();
    setToasts((current) => {
      // Repeat failures are the same message over and over; keep one and cap the stack so it can
      // never grow into a wall of text over the page.
      if (current.some((t) => t.message === message && t.tone === tone)) return current;
      return [...current, { id, message, tone }].slice(-4);
    });
    setTimeout(() => setToasts((current) => current.filter((t) => t.id !== id)), 6000);
  }, []);

  const value = useMemo<AppState>(
    () => ({
      bootstrap,
      loading,
      error,
      authRequired,
      signIn,
      signOut,
      reload,
      lang,
      setLang: setLangState,
      theme,
      setTheme: setThemeState,
      toasts,
      toast,
      dismissToast: (id) => setToasts((current) => current.filter((t) => t.id !== id)),
      activeProjectId,
      setActiveProjectId,
    }),
    [bootstrap, loading, error, authRequired, signIn, signOut, reload, lang, theme, toasts, toast, activeProjectId],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppState {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used inside AppProvider");
  return ctx;
}

export const t = (key: keyof typeof EN, lang: Lang): string => (lang === "ar" ? (AR[key] ?? EN[key] ?? key) : (EN[key] ?? key));

export interface StreamState {
  events: AgentEvent[];
  status: "idle" | "connecting" | "open" | "closed";
  subscribe: (runId: string, after?: number) => void;
}

/** Live run events over the conversation Durable Object, with one-time replay on reconnect. */
export function useConversationStream(conversationId: string | null): StreamState {
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [status, setStatus] = useState<StreamState["status"]>("idle");
  const socketRef = useRef<WebSocket | null>(null);
  const activeRunRef = useRef<string | null>(null);
  const lastSeqRef = useRef<number>(0);
  const retryRef = useRef(0);

  useEffect(() => {
    setEvents([]);
    lastSeqRef.current = 0;
    if (!conversationId) {
      setStatus("idle");
      return;
    }
    let closed = false;
    let timer: number | undefined;

    const connect = () => {
      if (closed) return;
      setStatus("connecting");
      const scheme = location.protocol === "https:" ? "wss" : "ws";
      const socket = new WebSocket(scheme + "://" + location.host + "/ws/conversations/" + conversationId);
      socketRef.current = socket;
      socket.onopen = () => {
        retryRef.current = 0;
        setStatus("open");
        if (activeRunRef.current) {
          socket.send(JSON.stringify({ type: "subscribe", runId: activeRunRef.current, after: lastSeqRef.current }));
        }
      };
      socket.onmessage = (message) => {
        try {
          const data = JSON.parse(String(message.data)) as { kind?: string; event?: AgentEvent };
          if (data.kind === "event" && data.event) {
            const event = data.event;
            lastSeqRef.current = Math.max(lastSeqRef.current, event.sequence_id);
            setEvents((current) => {
              if (current.some((e) => e.sequence_id === event.sequence_id && e.run_id === event.run_id)) return current;
              return [...current, event].sort((a, b) => a.sequence_id - b.sequence_id);
            });
          }
        } catch {
          /* ignore malformed frame */
        }
      };
      socket.onclose = () => {
        if (closed) return;
        setStatus("closed");
        retryRef.current = Math.min(retryRef.current + 1, 6);
        timer = window.setTimeout(connect, 800 * retryRef.current);
      };
      socket.onerror = () => socket.close();
    };

    connect();
    return () => {
      closed = true;
      if (timer) window.clearTimeout(timer);
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, [conversationId]);

  const subscribe = useCallback((runId: string, after = 0) => {
    activeRunRef.current = runId;
    lastSeqRef.current = after;
    const socket = socketRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "subscribe", runId, after }));
    }
  }, []);

  // A stable identity: consumers put this object in effect dependency lists, and a new object on
  // every render would re-run those effects forever.
  return useMemo(() => ({ events, status, subscribe }), [events, status, subscribe]);
}

export function formatTime(iso: string, lang: Lang): string {
  try {
    return new Intl.DateTimeFormat(lang === "ar" ? "ar-EG" : "en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      day: "2-digit",
      month: "short",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function statusTone(status: string): "ok" | "warn" | "err" | "info" | "accent" {
  if (["completed", "healthy", "verified", "success", "ready"].includes(status)) return "ok";
  if (["failed", "error", "unreachable", "paid_model_blocked"].includes(status)) return "err";
  if (["waiting", "waiting_for_quota", "partial", "degraded", "unverified", "revision"].includes(status)) return "warn";
  if (["running", "planning", "reviewing", "in_progress"].includes(status)) return "accent";
  return "info";
}
