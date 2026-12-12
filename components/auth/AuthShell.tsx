import Link from "next/link";
import { LeafMark, ThemeToggle } from "../AppShell";

export function AuthShell({ title, subtitle, children, footer }: { title: string; subtitle?: string; children: React.ReactNode; footer?: React.ReactNode }) {
  return (
    <main className="grid min-h-[100dvh] place-items-center px-4 py-10">
      <div className="absolute top-4 right-4"><ThemeToggle /></div>
      <div className="w-full max-w-[420px]">
        <Link href="/" className="mb-6 flex items-center justify-center gap-2.5">
          <span className="grid size-10 place-items-center rounded-xl bg-accentsoft text-accent"><LeafMark className="size-6" /></span>
          <span className="text-xl font-semibold tracking-tight">Verdora OS</span>
        </Link>
        <section className="glass rounded-2xl p-6 sm:p-7">
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
          <div className="mt-5">{children}</div>
        </section>
        {footer && <p className="mt-4 text-center text-sm text-muted">{footer}</p>}
      </div>
    </main>
  );
}
