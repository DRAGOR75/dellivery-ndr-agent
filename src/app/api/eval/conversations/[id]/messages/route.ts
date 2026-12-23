import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { processCustomerMessage } from "@/lib/agent";
import { isEvalHooksEnabled } from "@/lib/eval-auth";
import { logger } from "@/lib/logger";

const bodySchema = z.object({
  text: z.string().min(1),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  if (!isEvalHooksEnabled()) {
    return NextResponse.json({ error: "Eval hooks disabled" }, { status: 404 });
  }

  const { id } = await context.params;
  let parsed;
  try {
    const json = await req.json();
    parsed = bodySchema.parse(json);
  } catch {
    return NextResponse.json({ error: "Invalid payload. Expected { text }" }, { status: 400 });
  }

  try {
    const result = await processCustomerMessage({
      conversationId: id,
      text: parsed.text,
    });

    return NextResponse.json({
      messages: result.messages,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "unknown";
    if (message === "Conversation not found") {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }
    logger.error("eval_message_failed", { conversationId: id, error: message });
    return NextResponse.json({ error: "Failed to process message" }, { status: 500 });
  }
}
