import { NextRequest, NextResponse } from "next/server";
import { ConversationState, TimelineEventType } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";

const bodySchema = z.object({
  enabled: z.boolean(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  let parsed;
  try {
    parsed = bodySchema.parse(await req.json());
  } catch {
    return NextResponse.json({ error: "Expected { enabled: boolean }" }, { status: 400 });
  }

  const conv = await prisma.conversation.findUnique({ where: { id } });
  if (!conv) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  }

  const nextState = parsed.enabled
    ? ConversationState.human_takeover
    : conv.state === ConversationState.human_takeover
      ? ConversationState.active
      : conv.state;

  const updated = await prisma.conversation.update({
    where: { id },
    data: {
      humanTakeover: parsed.enabled,
      state: nextState,
    },
  });

  await prisma.timelineEvent.create({
    data: {
      shipmentId: conv.shipmentId,
      conversationId: conv.id,
      type: TimelineEventType.human_takeover,
      summary: parsed.enabled
        ? "Human takeover enabled — AI replies paused"
        : "Human takeover disabled — AI replies resumed",
      payload: { enabled: parsed.enabled },
    },
  });

  return NextResponse.json({
    id: updated.id,
    humanTakeover: updated.humanTakeover,
    state: updated.state,
  });
}
