import type { NextRequest } from "next/server";
import { history } from "@/lib/gateway";
import { authorize, fail, isResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

/** GET /api/history?node=AER-01&metric=temp → { A: [...], M: [...], B: [...] } */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if (isResponse(a)) return a;
  const q = req.nextUrl.searchParams;
  const h = await history(q.get("node") ?? "", q.get("metric") ?? "");
  return h ? Response.json(h) : fail(404, "Unknown sensor");
}
