import CropProfiles from "@/components/CropProfiles";
import { requirePage } from "@/lib/auth/guard";

export const metadata = { title: "Crop profiles · Verdora OS" };

export default async function Page() {
  await requirePage("crops");
  return <CropProfiles />;
}
