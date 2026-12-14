import { useState } from "react";
import { useApp } from "../lib/app";

export function LoginPage() {
  const { signIn, lang } = useApp();
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!passcode || busy) return;
    setBusy(true);
    setError(null);
    try {
      await signIn(passcode);
      setPasscode("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <form className="card login-card" onSubmit={submit}>
        <div className="brand-block">
          <div className="brand-mark">H</div>
          <div>
            <h1>Hindawy AI Workspace</h1>
            <p className="muted">Private owner access</p>
          </div>
        </div>
        <label className="field">
          <span className="label">Passcode</span>
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
            placeholder={lang === "ar" ? "رمز الدخول" : "Workspace passcode"}
          />
        </label>
        {error ? <p className="login-error">{error}</p> : null}
        <button className="btn btn-primary" type="submit" disabled={busy || !passcode}>
          {busy ? "Checking..." : "Sign in"}
        </button>
        <p className="muted small">This workspace is private. Only the owner holds the passcode.</p>
      </form>
    </div>
  );
}
