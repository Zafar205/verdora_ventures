import Surveillance from "@/components/Surveillance";
import { requirePage } from "@/lib/auth/guard";

export const metadata = { title: "Surveillance · Sustain Agro" };

export default async function Page() {
  await requirePage("surveillance");
  return <Surveillance />;
}
