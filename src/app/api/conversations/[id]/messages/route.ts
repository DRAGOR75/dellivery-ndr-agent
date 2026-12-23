import { NextRequest, NextResponse } from "next/server";
import { MessageRole, TimelineEventType } from "@prisma/client";
import { z } from "zod";
import { processCustomerMessage } from "@/lib/agent";
import { prisma } from "@/lib/db";
import { maskPII } from "@/lib/safety";

const bodySchema = z.object({
  text: z.string().min(1),
  sender: z.enum(["customer", "human_ops"]).default("customer"),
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
    return NextResponse.json({ error: "Expected { text, sender?: 'customer'|'human_ops' }" }, { status: 400 });
  }

  if (parsed.sender === "human_ops") {
    const conv = await prisma.conversation.findUnique({
      where: { id },
      include: { shipment: true },
    });
    if (!conv) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }
    const masked = maskPII(parsed.text, {
      customerName: conv.shipment.customerName,
      customerPhone: conv.shipment.customerPhone,
      addressLine1: conv.shipment.addressLine1,
      landmark: conv.shipment.landmark,
    });
    const msg = await prisma.message.create({
      data: {
        conversationId: id,
        role: MessageRole.human_ops,
        text: parsed.text,
        maskedText: masked,
      },
    });
    await prisma.timelineEvent.create({
      data: {
        shipmentId: conv.shipmentId,
        conversationId: conv.id,
        type: TimelineEventType.message_sent,
        summary: `Manual ops reply sent: ${masked.slice(0, 120)}`,
      },
    });
    return NextResponse.json({ message: msg });
  }

  try {
    const result = await processCustomerMessage({ conversationId: id, text: parsed.text });
    return NextResponse.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed";
    return NextResponse.json({ error: msg }, { status: msg === "Conversation not found" ? 404 : 500 });
  }
}
