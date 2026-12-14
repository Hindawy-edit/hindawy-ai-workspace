/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ["class", '[data-theme="dark"]'],
  content: ["./index.html", "./src/web/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        app: "var(--bg-app)",
        surface: "var(--bg-surface)",
        raised: "var(--bg-raised)",
        line: "var(--border)",
        ink: "var(--text-primary)",
        muted: "var(--text-secondary)",
        accent: "var(--accent)",
        ok: "var(--success)",
        warn: "var(--warning)",
        err: "var(--error)",
        info: "var(--info)"
      },
      fontFamily: {
        sans: ["Inter", "IBM Plex Sans Arabic", "system-ui", "sans-serif"],
        ar: ["IBM Plex Sans Arabic", "Inter", "system-ui", "sans-serif"],
        mono: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"]
      }
    }
  },
  plugins: []
};
