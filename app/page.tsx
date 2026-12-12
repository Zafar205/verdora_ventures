import Dashboard from "@/components/Dashboard";
import { requirePage } from "@/lib/auth/guard";

export default async function Home() {
  await requirePage("monitoring");
  return <Dashboard />;
}
