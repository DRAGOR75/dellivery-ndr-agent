import { NextRequest, NextResponse } from "next/server";
import { FailureReason, Language, ShipmentStatus, type Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const status = searchParams.get("status");
  const reason = searchParams.get("reason");
  const language = searchParams.get("language");
  const brand = searchParams.get("brand");
  const q = searchParams.get("q")?.trim();

  const where: Prisma.ShipmentWhereInput = {};
  if (status && Object.values(ShipmentStatus).includes(status as ShipmentStatus)) {
    where.status = status as ShipmentStatus;
  }
  if (reason && Object.values(FailureReason).includes(reason as FailureReason)) {
    where.failureReason = reason as FailureReason;
  }
  if (language && Object.values(Language).includes(language as Language)) {
    where.language = language as Language;
  }
  if (brand && brand !== "all") {
    where.brandName = brand;
  }
  if (q) {
    where.OR = [
      { awb: { contains: q, mode: "insensitive" } },
      { brandName: { contains: q, mode: "insensitive" } },
      { pincode: { contains: q } },
    ];
  }

  const [shipments, brands] = await Promise.all([
    prisma.shipment.findMany({
      where,
      orderBy: { updatedAt: "desc" },
      take: 100,
      include: {
        conversations: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: {
            id: true,
            state: true,
            language: true,
            humanTakeover: true,
            reminderSent: true,
            updatedAt: true,
          },
        },
        _count: { select: { timelineEvents: true } },
      },
    }),
    prisma.shipment.findMany({
      distinct: ["brandName"],
      where: { brandName: { not: null } },
      select: { brandName: true },
      orderBy: { brandName: "asc" },
    }),
  ]);

  return NextResponse.json({
    shipments: shipments.map((s) => ({
      id: s.id,
      awb: s.awb,
      brandName: s.brandName,
      failureReason: s.failureReason,
      rawReasonCode: s.rawReasonCode,
      language: s.language,
      status: s.status,
      city: s.city,
      pincode: s.pincode,
      codAmountInr: s.codAmountInr,
      paymentMode: s.paymentMode,
      outcomeType: s.outcomeType,
      reattemptDate: s.reattemptDate,
      reattemptSlot: s.reattemptSlot,
      pincodeServiceable: s.pincodeServiceable,
      firstContactedAt: s.firstContactedAt,
      resolvedAt: s.resolvedAt,
      updatedAt: s.updatedAt,
      latestConversation: s.conversations[0] ?? null,
      eventCount: s._count.timelineEvents,
    })),
    brands: brands.map((b) => b.brandName).filter(Boolean),
  });
}
