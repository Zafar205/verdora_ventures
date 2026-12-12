import type { NextRequest } from "next/server";
import { snapshot } from "@/lib/gateway";
import { authorize, isResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if (isResponse(a)) return a;
  return Response.json(await snapshot(a.role));
}
