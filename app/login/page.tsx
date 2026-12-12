import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/AuthShell";
import { LoginForm } from "@/components/auth/Forms";
import { safeNext } from "@/lib/auth/guard";
import { currentUser } from "@/lib/auth/session";

export const metadata = { title: "Sign in · Verdora OS" };

export default async function Page({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const next = safeNext((await searchParams).next);
  if (await currentUser()) redirect(next);
  const closed = process.env.SIGNUP_MODE === "closed";
  return (
    <AuthShell title="Sign in" subtitle="Monitor and control the greenhouse."
      footer={closed ? undefined : <>New here? <Link href="/signup" className="text-accent hover:underline">Request an account</Link></>}>
      <LoginForm next={next} />
    </AuthShell>
  );
}
