import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { maskPII } from "@/lib/safety";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ awb: string }> }
) {
  const { awb } = await context.params;
  const shipment = await prisma.shipment.findUnique({
    where: { awb },
    include: {
      conversations: {
        orderBy: { createdAt: "desc" },
        take: 1,
        include: {
          messages: { orderBy: { createdAt: "asc" } },
        },
      },
      timelineEvents: { orderBy: { createdAt: "desc" } },
    },
  });

  if (!shipment) {
    return NextResponse.json({ error: "Shipment not found" }, { status: 404 });
  }

  const known = {
    customerName: shipment.customerName,
    customerPhone: shipment.customerPhone,
    addressLine1: shipment.addressLine1,
    landmark: shipment.landmark,
  };

  const conv = shipment.conversations[0] ?? null;

  return NextResponse.json({
    shipment: {
      id: shipment.id,
      awb: shipment.awb,
      brandName: shipment.brandName,
      failureReason: shipment.failureReason,
      rawReasonCode: shipment.rawReasonCode,
      courierRemark: shipment.courierRemark,
      attemptNo: shipment.attemptNo,
      language: shipment.language,
      status: shipment.status,
      city: shipment.city,
      pincode: shipment.pincode,
      paymentMode: shipment.paymentMode,
      codAmountInr: shipment.codAmountInr,
      outcomeType: shipment.outcomeType,
      reattemptDate: shipment.reattemptDate,
      reattemptSlot: shipment.reattemptSlot,
      pincodeServiceable: shipment.pincodeServiceable,
      customerNameMasked: shipment.customerName ? maskPII(shipment.customerName, known) : null,
      customerPhoneMasked: shipment.customerPhone ? maskPII(shipment.customerPhone, known) : null,
      addressMasked: shipment.addressLine1 ? maskPII(shipment.addressLine1, known) : null,
      firstContactedAt: shipment.firstContactedAt,
      resolvedAt: shipment.resolvedAt,
    },
    conversation: conv
      ? {
          id: conv.id,
          state: conv.state,
          language: conv.language,
          humanTakeover: conv.humanTakeover,
          reminderSent: conv.reminderSent,
          messages: conv.messages.map((m) => ({
            id: m.id,
            role: m.role,
            text: m.text,
            maskedText: m.maskedText,
            createdAt: m.createdAt,
          })),
        }
      : null,
    timelineEvents: shipment.timelineEvents.map((e) => ({
      id: e.id,
      type: e.type,
      summary: e.summary,
      payload: e.payload,
      createdAt: e.createdAt,
    })),
  });
}
