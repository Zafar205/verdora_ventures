"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { Role } from "@/lib/model";
import { PORTAL, roleLabel } from "@/lib/rbac";

export interface ShellUser { name: string; email: string; role: Role }

const RoleCtx = createContext<{ role: Role; user: ShellUser | null }>({ role: "viewer", user: null });
export const useRole = () => useContext(RoleCtx);

const NAV = [
  { href: "/", label: "Monitoring & control", page: "monitoring" },
  { href: "/crops", label: "Crop profiles", page: "crops" },
  { href: "/surveillance", label: "Surveillance", page: "surveillance" },
  { href: "/admin/users", label: "Users", page: "users" },
] as const;

export function LeafMark({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 26c2-9 8-16 20-19-1 11-7 18-16 19" />
      <path d="M6 26c4-5 8-9 13-12" />
      <path d="M5 16c-1-4 1-8 5-9 1 3 0 6-2 8" />
    </svg>
  );
}

export function ThemeToggle() {
  const [light, setLight] = useState(false);
  useEffect(() => { const t = setTimeout(() => setLight(document.documentElement.dataset.theme === "light"), 0); return () => clearTimeout(t); }, []);
  const toggle = () => {
    const next = !light;
    setLight(next);
    if (next) document.documentElement.dataset.theme = "light"; else delete document.documentElement.dataset.theme;
    try { localStorage.setItem("theme", next ? "light" : "dark"); } catch {}
  };
  return (
    <button onClick={toggle} aria-label={light ? "Switch to dark mode" : "Switch to light mode"} title={light ? "Dark mode" : "Light mode"}
      className="grid size-9 place-items-center rounded-full border border-line bg-panel2 text-muted transition-colors hover:text-fg">
      <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {light
          ? <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" />
          : <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>}
      </svg>
    </button>
  );
}

function UserMenu({ user }: { user: ShellUser }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);

  async function signOut() {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    window.location.href = "/login";
  }
  const initials = user.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase() || "?";

  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu" aria-label={`Account menu for ${user.name}`}
        className="chip flex items-center gap-2 rounded-full py-1 pr-3 pl-1">
        <span className="grid size-7 place-items-center rounded-full bg-accentsoft text-xs font-semibold text-accent">{initials}</span>
        <span className="hidden text-sm font-medium sm:block">{user.name}</span>
      </button>
      {open && (
        <div role="menu" className="glass absolute right-0 z-50 mt-2 w-64 rounded-2xl p-2 shadow-xl" style={{ background: "var(--panel-solid)" }}>
          <div className="px-3 py-2">
            <div className="truncate text-sm font-semibold">{user.name}</div>
            <div className="truncate text-xs text-muted">{user.email}</div>
            <div className="mt-1.5 inline-block rounded-full bg-accentsoft px-2 py-0.5 text-xs font-medium text-accent">{roleLabel(user.role)}</div>
          </div>
          <div className="my-1 border-t border-line" />
          <Link role="menuitem" href="/account" onClick={() => setOpen(false)} className="block rounded-xl px-3 py-2 text-sm hover:bg-accentsoft">Account &amp; password</Link>
          <button role="menuitem" onClick={signOut} className="block w-full rounded-xl px-3 py-2 text-left text-sm hover:bg-accentsoft">Sign out</button>
        </div>
      )}
    </div>
  );
}

export default function AppShell({ user, children }: { user: ShellUser | null; children: React.ReactNode }) {
  const role: Role = user?.role ?? "viewer";
  const [alerts, setAlerts] = useState(0);
  const path = usePathname();

  // Badge: unacknowledged surveillance alerts, visible from every page.
  const showSurv = PORTAL[role].pages.includes("surveillance");
  useEffect(() => {
    if (!showSurv) return;
    const load = () =>
      fetch("/api/surveillance", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => d && setAlerts(d.alerts.filter((a: { acknowledged: boolean }) => !a.acknowledged).length))
        .catch(() => {});
    const first = setTimeout(load, 0);
    const id = setInterval(load, 5000);
    return () => { clearTimeout(first); clearInterval(id); };
  }, [role, showSurv]);

  if (!user) return <>{children}</>;

  return (
    <RoleCtx.Provider value={{ role, user }}>
      <div className="sticky top-0 z-40 border-b border-line bg-bg/70 backdrop-blur-xl">
        <div className="mx-auto flex w-full max-w-[1720px] flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3 sm:px-6">
          <Link href="/" className="flex items-center gap-2.5">
            <span className="grid size-9 place-items-center rounded-xl bg-accentsoft text-accent"><LeafMark className="size-5" /></span>
            <span className="leading-tight">
              <span className="block text-[17px] font-semibold tracking-tight">Verdora OS</span>
              <span className="block text-xs text-muted">Sustain Agro · {PORTAL[role].name}</span>
            </span>
          </Link>
          <nav aria-label="Main" className="mr-auto flex gap-1">
            {NAV.filter((n) => PORTAL[role].pages.includes(n.page)).map((n) => {
              const active = n.href === "/" ? path === "/" : path.startsWith(n.href);
              return (
                <Link key={n.href} href={n.href} aria-current={active ? "page" : undefined}
                  className={`flex items-center gap-2 rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors ${active ? "bg-accentsoft text-accent" : "text-muted hover:text-fg"}`}>
                  {n.label}
                  {n.href === "/surveillance" && alerts > 0 && (
                    <span className="rounded-full bg-crit px-1.5 text-xs font-semibold text-bg">{alerts}</span>
                  )}
                </Link>
              );
            })}
          </nav>
          <ThemeToggle />
          <UserMenu user={user} />
        </div>
      </div>
      {children}
    </RoleCtx.Provider>
  );
}
