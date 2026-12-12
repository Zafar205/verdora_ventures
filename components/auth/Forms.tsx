"use client";
import Link from "next/link";
import { useState } from "react";

async function post(path: string, body: unknown) {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, data: data as { error?: string; message?: string; signedIn?: boolean } };
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

const input = "w-full rounded-xl border border-line bg-panel2 px-3 py-2.5 text-[15px] placeholder:text-muted/60 focus:border-accent";

function PasswordInput({ id, value, onChange, autoComplete, label, hint }: { id: string; value: string; onChange: (v: string) => void; autoComplete: string; label: string; hint?: string }) {
  const [show, setShow] = useState(false);
  return (
    <Field label={label} hint={hint}>
      <span className="relative block">
        <input id={id} name={id} type={show ? "text" : "password"} required value={value} autoComplete={autoComplete}
          onChange={(e) => onChange(e.target.value)} className={`${input} pr-16`} />
        <button type="button" onClick={() => setShow((s) => !s)} aria-pressed={show}
          className="absolute inset-y-0 right-2 my-auto h-7 rounded-lg px-2 text-xs font-medium text-muted hover:text-fg">{show ? "Hide" : "Show"}</button>
      </span>
    </Field>
  );
}

function Submit({ busy, children }: { busy: boolean; children: React.ReactNode }) {
  return (
    <button type="submit" disabled={busy} className="w-full rounded-full bg-accent px-4 py-2.5 font-semibold text-bg transition-opacity hover:opacity-90 disabled:opacity-60">
      {busy ? "Please wait…" : children}
    </button>
  );
}

const Alert = ({ error }: { error: string | null }) =>
  error ? <p role="alert" className="rounded-xl border border-crit/40 bg-crit/10 px-3 py-2 text-sm text-crit">{error}</p> : null;
const Notice = ({ text }: { text: string | null }) =>
  text ? <p role="status" className="rounded-xl border border-line bg-accentsoft px-3 py-2 text-sm">{text}</p> : null;

export function LoginForm({ next }: { next: string }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const r = await post("/api/auth/login", { email, password }).catch(() => null);
    if (r?.ok) { window.location.href = next; return; } // full load: the shell re-reads the session
    setError(r ? r.data.error ?? "Sign-in failed" : "Cannot reach the server");
    setBusy(false);
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <Alert error={error} />
      <Field label="Email"><input id="email" name="email" type="email" required autoComplete="username" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} className={input} /></Field>
      <PasswordInput id="password" label="Password" autoComplete="current-password" value={password} onChange={setPassword} />
      <div className="text-right text-sm"><Link href="/forgot-password" className="text-accent hover:underline">Forgot password?</Link></div>
      <Submit busy={busy}>Sign in</Submit>
    </form>
  );
}

export function SignupForm() {
  const [f, setF] = useState({ name: "", email: "", password: "" });
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const r = await post("/api/auth/signup", f).catch(() => null);
    if (r?.ok) {
      if (r.data.signedIn) { window.location.href = "/"; return; }
      setDone(r.data.message ?? "Request received.");
    } else setError(r ? r.data.error ?? "Sign-up failed" : "Cannot reach the server");
    setBusy(false);
  }

  if (done) return <div className="space-y-4"><Notice text={done} /><Link href="/login" className="block text-center text-sm text-accent hover:underline">Back to sign in</Link></div>;
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <Alert error={error} />
      <Field label="Full name"><input name="name" required autoComplete="name" autoFocus value={f.name} onChange={(e) => set("name")(e.target.value)} className={input} /></Field>
      <Field label="Email"><input name="email" type="email" required autoComplete="email" value={f.email} onChange={(e) => set("email")(e.target.value)} className={input} /></Field>
      <PasswordInput id="password" label="Password" autoComplete="new-password" value={f.password} onChange={set("password")} hint="At least 10 characters, with letters and numbers." />
      <Submit busy={busy}>Create account</Submit>
    </form>
  );
}

export function ForgotForm() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const r = await post("/api/auth/forgot", { email }).catch(() => null);
    if (r?.ok) setDone(r.data.message ?? "Check your email.");
    else setError(r ? r.data.error ?? "Request failed" : "Cannot reach the server");
    setBusy(false);
  }

  if (done) return <div className="space-y-4"><Notice text={done} /><Link href="/login" className="block text-center text-sm text-accent hover:underline">Back to sign in</Link></div>;
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <Alert error={error} />
      <Field label="Email"><input name="email" type="email" required autoComplete="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} className={input} /></Field>
      <Submit busy={busy}>Send reset link</Submit>
    </form>
  );
}

export function ResetForm({ token }: { token: string }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password !== confirm) { setError("Passwords don't match"); return; }
    setBusy(true); setError(null);
    const r = await post("/api/auth/reset", { token, password }).catch(() => null);
    if (r?.ok) setDone(true);
    else setError(r ? r.data.error ?? "Reset failed" : "Cannot reach the server");
    setBusy(false);
  }

  if (done) return <div className="space-y-4"><Notice text="Password updated. You've been signed out everywhere." /><Link href="/login" className="block rounded-full bg-accent px-4 py-2.5 text-center font-semibold text-bg">Sign in</Link></div>;
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <Alert error={error} />
      <PasswordInput id="password" label="New password" autoComplete="new-password" value={password} onChange={setPassword} hint="At least 10 characters, with letters and numbers." />
      <PasswordInput id="confirm" label="Confirm new password" autoComplete="new-password" value={confirm} onChange={setConfirm} />
      <Submit busy={busy}>Set new password</Submit>
    </form>
  );
}

export function ChangePasswordForm() {
  const [f, setF] = useState({ current: "", next: "", confirm: "" });
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setOk(false);
    if (f.next !== f.confirm) { setError("New passwords don't match"); return; }
    setBusy(true); setError(null);
    const r = await post("/api/auth/password", { current: f.current, next: f.next }).catch(() => null);
    if (r?.ok) { setOk(true); setF({ current: "", next: "", confirm: "" }); }
    else setError(r ? r.data.error ?? "Update failed" : "Cannot reach the server");
    setBusy(false);
  }

  return (
    <form onSubmit={submit} className="max-w-sm space-y-4" noValidate>
      <Alert error={error} />
      <Notice text={ok ? "Password changed. Your other sessions were signed out." : null} />
      <PasswordInput id="current" label="Current password" autoComplete="current-password" value={f.current} onChange={set("current")} />
      <PasswordInput id="next" label="New password" autoComplete="new-password" value={f.next} onChange={set("next")} hint="At least 10 characters, with letters and numbers." />
      <PasswordInput id="confirm" label="Confirm new password" autoComplete="new-password" value={f.confirm} onChange={set("confirm")} />
      <Submit busy={busy}>Change password</Submit>
    </form>
  );
}
