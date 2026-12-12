import Link from "next/link";
import { AuthShell } from "@/components/auth/AuthShell";
import { ResetForm } from "@/components/auth/Forms";

export const metadata = { title: "Choose a new password · Verdora OS" };

export default async function Page({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  return (
    <AuthShell title="Choose a new password" footer={<Link href="/login" className="text-accent hover:underline">Back to sign in</Link>}>
      {token ? <ResetForm token={token} /> : (
        <p className="text-sm text-muted">This reset link is incomplete. <Link href="/forgot-password" className="text-accent hover:underline">Request a new one</Link>.</p>
      )}
    </AuthShell>
  );
}
