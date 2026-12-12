import type { NextRequest } from "next/server";
import { ackSurv } from "@/lib/surveillance";
import { authorize, fail, isResponse } from "@/lib/http";

export async function POST(req: NextRequest) {
  const a = await authorize(req, { page: "surveillance", action: "ack" });
  if (isResponse(a)) return a;
  const b = await req.json().catch(() => null);
  if (!b || typeof b.id !== "string") return fail(400, "Bad request");
  return (await ackSurv(b.id)) ? Response.json({ ok: true }) : fail(404, "Alert no longer active");
}
