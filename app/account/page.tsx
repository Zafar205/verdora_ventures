import { ChangePasswordForm } from "@/components/auth/Forms";
import { Card, Pill } from "@/components/ui";
import { requireUser } from "@/lib/auth/guard";
import { roleLabel } from "@/lib/rbac";

export const metadata = { title: "Account · Verdora OS" };

export default async function Page() {
  const user = await requireUser();
  return (
    <div className="mx-auto w-full max-w-[900px] space-y-5 px-4 pt-6 pb-12 sm:px-6">
      <Card title="Your account">
        <dl className="grid gap-4 px-4 py-4 text-sm sm:grid-cols-3">
          <div><dt className="text-muted">Name</dt><dd className="font-medium">{user.name}</dd></div>
          <div><dt className="text-muted">Email</dt><dd className="font-medium break-all">{user.email}</dd></div>
          <div><dt className="text-muted">Role</dt><dd><Pill tone="ok">{roleLabel(user.role)}</Pill></dd></div>
        </dl>
      </Card>
      <Card title="Change password"><div className="px-4 py-4"><ChangePasswordForm /></div></Card>
    </div>
  );
}
