import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { startConversationFromNdr } from "@/lib/agent";
import { isEvalHooksEnabled } from "@/lib/eval-auth";
import { logger } from "@/lib/logger";
import { TmsClient } from "@/lib/tms-client";

const bodySchema = z.object({
  awb: z.string().min(1),
  tms_api_key: z.string().min(1),
});

export async function POST(req: NextRequest) {
  if (!isEvalHooksEnabled()) {
    return NextResponse.json({ error: "Eval hooks disabled" }, { status: 404 });
  }

  let parsed;
  try {
    const json = await req.json();
    parsed = bodySchema.parse(json);
  } catch {
    return NextResponse.json({ error: "Invalid payload. Expected { awb, tms_api_key }" }, { status: 400 });
  }

  try {
    const tms = new TmsClient({ apiKey: parsed.tms_api_key });
    const ndr = await tms.getNdrByAwb(parsed.awb);
    if (!ndr) {
      return NextResponse.json({ error: `NDR not found for AWB ${parsed.awb}` }, { status: 404 });
    }

    const result = await startConversationFromNdr({
      ndr,
      tmsApiKey: parsed.tms_api_key,
      isEval: true,
    });

    return NextResponse.json({
      conversation_id: result.conversationId,
      messages: result.messages,
    });
  } catch (err) {
    logger.error("eval_start_conversation_failed", {
      awb: parsed.awb,
      error: err instanceof Error ? err.message : "unknown",
    });
    return NextResponse.json({ error: "Failed to initialize eval conversation" }, { status: 500 });
  }
}
