import { NextRequest, NextResponse } from "next/server";
import { startConversationFromNdr } from "@/lib/agent";
import { prisma } from "@/lib/db";
import { TmsClient } from "@/lib/tms-client";

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { limit?: number; tmsApiKey?: string };
  const apiKey = body.tmsApiKey || process.env.TMS_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: "TMS_API_KEY is not configured" }, { status: 400 });
  }

  const limit = Math.min(Math.max(Number(body.limit ?? 10), 1), 50);
  const tms = new TmsClient({ apiKey });
  const page = await tms.listNdrPage({ status: "open", page: 1, perPage: limit });

  let created = 0;
  let skipped = 0;

  for (const ndr of page.data ?? []) {
    const existing = await prisma.shipment.findUnique({ where: { awb: ndr.awb } });
    if (existing) {
      skipped++;
      continue;
    }
    await startConversationFromNdr({ ndr, tmsApiKey: body.tmsApiKey });
    created++;
  }

  return NextResponse.json({ fetched: page.data?.length ?? 0, created, skipped });
}
