/** Public base URL for links in emails. Never derived from request headers in production (reset-link poisoning). */
export function appUrl(req: Request): string | null {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, "");
  // Vercel: the stable production domain on production, the deployment URL on previews.
  if (process.env.VERCEL_ENV === "production" && process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  if (process.env.NODE_ENV !== "production") return new URL(req.url).origin;
  return null;
}
