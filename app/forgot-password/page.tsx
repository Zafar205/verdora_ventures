import Link from "next/link";
import { AuthShell } from "@/components/auth/AuthShell";
import { ForgotForm } from "@/components/auth/Forms";

export const metadata = { title: "Reset password · Verdora OS" };

export default function Page() {
  return (
    <AuthShell title="Forgot your password?" subtitle="Enter your email and we'll send a reset link."
      footer={<Link href="/login" className="text-accent hover:underline">Back to sign in</Link>}>
      <ForgotForm />
    </AuthShell>
  );
}
