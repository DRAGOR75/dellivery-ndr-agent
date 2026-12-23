import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const conv = await prisma.conversation.findUnique({
    where: { id },
    include: {
      shipment: {
        select: {
          awb: true,
          brandName: true,
          failureReason: true,
          codAmountInr: true,
          status: true,
          language: true,
          paymentMode: true,
          pincode: true,
        },
      },
      messages: { orderBy: { createdAt: "asc" } },
    },
  });

  if (!conv) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  }

  return NextResponse.json({
    id: conv.id,
    state: conv.state,
    language: conv.language,
    humanTakeover: conv.humanTakeover,
    reminderSent: conv.reminderSent,
    shipment: conv.shipment,
    messages: conv.messages.map((m) => ({
      id: m.id,
      role: m.role,
      text: m.text,
      createdAt: m.createdAt,
    })),
  });
}
