import { NextRequest, NextResponse } from "next/server";
import { startConversationFromNdr } from "@/lib/agent";
import { logger } from "@/lib/logger";
import type { TmsNdrEvent } from "@/lib/types";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { event?: string; data?: TmsNdrEvent } & Partial<TmsNdrEvent>;
    const ndr = (body.data ?? body) as TmsNdrEvent;

    if (!ndr?.awb || !ndr?.reason_code) {
      return NextResponse.json({ error: "Missing awb or reason_code" }, { status: 400 });
    }

    const res = await startConversationFromNdr({ ndr });
    return NextResponse.json({ ok: true, conversationId: res.conversationId });
  } catch (err) {
    logger.error("webhook_tms_failed", { error: err instanceof Error ? err.message : "unknown" });
    return NextResponse.json({ error: "Webhook ingestion failed" }, { status: 500 });
  }
}
