import { redirect } from "next/navigation";
import { PORTAL, type Page } from "../rbac";
import { currentUser } from "./session";

/** For server components: send visitors without access away. The API enforces the same rules independently. */
export async function requirePage(page: Page) {
  const user = await currentUser();
  if (!user) redirect("/login");
  if (!PORTAL[user.role].pages.includes(page)) redirect("/");
  return user;
}

export async function requireUser() {
  const user = await currentUser();
  if (!user) redirect("/login");
  return user;
}

/** Only same-site relative paths are allowed as a post-login destination (prevents open redirects). */
export const safeNext = (n: unknown) => (typeof n === "string" && n.startsWith("/") && !n.startsWith("//") && !n.startsWith("/\\") ? n : "/");
