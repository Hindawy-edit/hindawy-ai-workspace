import type { CSSProperties, ReactNode } from "react";
import { renderInline } from "../lib/markdown";
import { statusTone } from "../lib/app";

export function Pill({ children, tone, dot = true }: { children: ReactNode; tone?: "ok" | "warn" | "err" | "info" | "accent"; dot?: boolean }) {
  return (
    <span className="pill" data-tone={tone}>
      {dot ? <span className="pill-dot" /> : null}
      {children}
    </span>
  );
}

export function StatusPill({ status }: { status: string }) {
  return <Pill tone={statusTone(status)}>{status.replace(/_/g, " ")}</Pill>;
}

export function Panel({ children, className = "", style, dir }: { children: ReactNode; className?: string; style?: CSSProperties; dir?: "ltr" | "rtl" }) {
  return <div className={"panel " + className} style={style} dir={dir}>{children}</div>;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="field">
      <label className="label">{label}</label>
      {children}
      {hint ? <div className="tiny muted" style={{ marginTop: 4 }}>{hint}</div> : null}
    </div>
  );
}

export function EmptyState({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="panel panel-pad" style={{ textAlign: "center", padding: "36px 20px" }}>
      <div className="card-title" style={{ marginBottom: 6 }}>{title}</div>
      <div className="small muted" style={{ maxWidth: 460, margin: "0 auto 14px" }}>{body}</div>
      {action}
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="row small muted">
      <span
        aria-hidden
        style={{
          width: 12,
          height: 12,
          borderRadius: 999,
          border: "2px solid var(--border)",
          borderTopColor: "var(--accent)",
          display: "inline-block",
          animation: "spin 0.8s linear infinite",
        }}
      />
      {label ?? "Loading"}
      <style>{"@keyframes spin { to { transform: rotate(360deg); } }"}</style>
    </div>
  );
}

export function Toasts({
  toasts,
  onDismiss,
}: {
  toasts: { id: string; message: string; tone: "ok" | "err" | "info" }[];
  onDismiss: (id: string) => void;
}) {
  return (
    <div className="toast-stack" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className="toast" data-tone={toast.tone}>
          <div className="between">
            <span>{toast.message}</span>
            <button className="btn btn-sm btn-ghost" onClick={() => onDismiss(toast.id)} aria-label="Dismiss">
              x
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Minimal, dependency-free markdown renderer for agent output. Escapes HTML first. */
export function Markdown({ text }: { text: string }) {

  const lines = text.split("\n");
  const html: string[] = [];
  let listType: "ul" | "ol" | null = null;

  const closeList = () => {
    if (listType) {
      html.push("</" + listType + ">");
      listType = null;
    }
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      closeList();
      continue;
    }
    const heading = line.match(/^(#{2,4})\s+(.*)$/);
    if (heading) {
      closeList();
      const level = Math.min(heading[1].length, 4);
      html.push("<h" + level + ">" + renderInline(heading[2]) + "</h" + level + ">");
      continue;
    }
    const ordered = line.match(/^\s*(\d+)\.\s+(.*)$/);
    if (ordered) {
      if (listType !== "ol") {
        closeList();
        html.push("<ol>");
        listType = "ol";
      }
      html.push("<li>" + renderInline(ordered[2]) + "</li>");
      continue;
    }
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    if (bullet) {
      if (listType !== "ul") {
        closeList();
        html.push("<ul>");
        listType = "ul";
      }
      html.push("<li>" + renderInline(bullet[1]) + "</li>");
      continue;
    }
    if (/^---+$/.test(line.trim())) {
      closeList();
      html.push('<hr style="border:none;border-top:1px solid var(--border);margin:14px 0" />');
      continue;
    }
    closeList();
    html.push("<p>" + renderInline(line) + "</p>");
  }
  closeList();

  // dir="auto" lets each answer pick its direction from its own first strong character, so an
  // English answer stays LTR inside an Arabic page and an Arabic one stays RTL.
  return <div className="prose-workspace" dir="auto" dangerouslySetInnerHTML={{ __html: html.join("") }} />;
}
