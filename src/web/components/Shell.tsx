import { useState, type ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { useApp } from "../lib/app";
import { Toasts, Pill } from "./ui";

const NAV = [
  { to: "/", label: "Workspace", ar: "الرئيسية", end: true },
  { to: "/projects", label: "Projects", ar: "المشاريع" },
  { to: "/agents", label: "Agent Studio", ar: "الوكلاء" },
  { to: "/models", label: "Model Registry", ar: "الموديلات" },
  { to: "/model-team", label: "Model Team", ar: "فريق الموديلات" },
  { to: "/workflows", label: "Runs", ar: "التشغيلات" },
  { to: "/research", label: "Research", ar: "الأبحاث" },
  { to: "/references", label: "References", ar: "المراجع" },
  { to: "/files", label: "Files", ar: "الملفات" },
  { to: "/usage", label: "Usage & Quotas", ar: "الاستهلاك" },
  { to: "/settings", label: "Settings", ar: "الإعدادات" },
];

export function Shell({ children }: { children: ReactNode }) {
  const { bootstrap, lang, setLang, theme, setTheme, toasts, dismissToast } = useApp();
  const [open, setOpen] = useState(false);

  return (
    <>
      <div className="app-shell">
        <aside className={"sidebar" + (open ? " open" : "")} aria-label="Primary">
          <div className="brand">
            <div className="brand-mark">HW</div>
            <div>
              <div className="brand-name">Hindawy</div>
              <div className="brand-sub">AI Workspace</div>
            </div>
          </div>

          <div className="nav-section">{lang === "ar" ? "مساحة العمل" : "Workspace"}</div>
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) => "nav-item" + (isActive ? " active" : "")}
              onClick={() => setOpen(false)}
            >
              <span>{lang === "ar" ? item.ar : item.label}</span>
            </NavLink>
          ))}

          <div style={{ marginTop: "auto", paddingTop: 16 }}>
            <div className="nav-section">{lang === "ar" ? "المشروع" : "Project"}</div>
            <div className="small muted" style={{ padding: "0 8px 8px" }}>
              {bootstrap?.projects[0]?.name ?? "No project"}
            </div>
            <div className="row wrap" style={{ padding: "0 8px" }}>
              <Pill tone={bootstrap?.app.provider_mode === "live" ? "ok" : "warn"}>
                {bootstrap?.app.provider_mode === "live" ? "live models" : "fixture models"}
              </Pill>
              <Pill tone={bootstrap?.app.environment === "production" ? "ok" : "info"}>
                {bootstrap?.app.environment ?? "dev"}
              </Pill>
            </div>
            <div className="row" style={{ padding: "10px 8px 0", gap: 6 }}>
              <button className="btn btn-sm" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
                {theme === "dark" ? "Light" : "Dark"}
              </button>
              <button className="btn btn-sm" onClick={() => setLang(lang === "ar" ? "en" : "ar")}>
                {lang === "ar" ? "English" : "عربي"}
              </button>
            </div>
          </div>
        </aside>

        <div className="main-col">
          <div className="mobile-bar">
            <button className="btn btn-sm" onClick={() => setOpen((v) => !v)} aria-label="Toggle navigation">
              Menu
            </button>
            <div className="brand-name">
              HINDAWY<span className="brand-name-long"> AI WORKSPACE</span>
            </div>
            <Pill tone={bootstrap?.app.provider_mode === "live" ? "ok" : "warn"}>
              {bootstrap?.app.provider_mode ?? "mock"}
            </Pill>
          </div>
          {children}
        </div>
      </div>
      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </>
  );
}
