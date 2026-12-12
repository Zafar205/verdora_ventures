import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/AuthShell";
import { SignupForm } from "@/components/auth/Forms";
import { currentUser } from "@/lib/auth/session";

export const metadata = { title: "Create account · Verdora OS" };

export default async function Page() {
  if (await currentUser()) redirect("/");
  const mode = process.env.SIGNUP_MODE ?? "approval";
  return (
    <AuthShell title="Create account"
      subtitle={mode === "approval" ? "An administrator approves new accounts before they can sign in." : mode === "closed" ? undefined : "New accounts start as viewers."}
      footer={<>Already have an account? <Link href="/login" className="text-accent hover:underline">Sign in</Link></>}>
      {mode === "closed" ? <p className="text-sm text-muted">Sign-up is disabled. Ask an administrator to create an account for you.</p> : <SignupForm />}
    </AuthShell>
  );
}
