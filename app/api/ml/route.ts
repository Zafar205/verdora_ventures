import type { NextRequest } from "next/server";
import { mlAdvice } from "@/lib/gateway";
import { fail } from "@/lib/http";

export const dynamic = "force-dynamic";

/** GET /api/ml?shed=hydroponic&hours=6 → forecasts, setpoints, reasons, warnings and chart series. */
export function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const hours = Math.min(12, Math.max(1, Number(q.get("hours") ?? 6) || 6));
  const a = mlAdvice(q.get("shed") ?? "", hours);
  return a ? Response.json(a) : fail(404, "Unknown shed");
}
