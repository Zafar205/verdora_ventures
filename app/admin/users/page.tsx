import UsersAdmin from "@/components/UsersAdmin";
import { requirePage } from "@/lib/auth/guard";

export const metadata = { title: "Users · Verdora OS" };

export default async function Page() {
  await requirePage("users");
  return <UsersAdmin />;
}
