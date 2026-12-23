import { NextResponse } from "next/server";
import { ShipmentStatus } from "@prisma/client";
import { prisma } from "@/lib/db";

const RESCUED_STATUSES: ShipmentStatus[] = [
  ShipmentStatus.rescheduled,
  ShipmentStatus.address_updated,
  ShipmentStatus.converted_prepaid,
];

export async function GET() {
  const [totalShipments, contacted, resolvedRows, rescued] = await Promise.all([
    prisma.shipment.count(),
    prisma.shipment.count({ where: { firstContactedAt: { not: null } } }),
    prisma.shipment.findMany({
      where: { resolvedAt: { not: null }, firstContactedAt: { not: null } },
      select: { firstContactedAt: true, resolvedAt: true },
    }),
    prisma.shipment.count({ where: { status: { in: RESCUED_STATUSES } } }),
  ]);

  const resolved = resolvedRows.length;
  const rescuedPct = contacted > 0 ? Math.round((rescued / contacted) * 1000) / 10 : 0;

  let avgTimeToResolveMinutes = 0;
  if (resolved > 0) {
    const totalMs = resolvedRows.reduce((sum, r) => {
      if (!r.firstContactedAt || !r.resolvedAt) return sum;
      return sum + Math.max(0, r.resolvedAt.getTime() - r.firstContactedAt.getTime());
    }, 0);
    avgTimeToResolveMinutes = Math.round((totalMs / resolved / 60_000) * 10) / 10;
  }

  const estSavingsInr = rescued * 175; // Midpoint of ₹150–₹200 RTO loss

  return NextResponse.json({
    totalShipments,
    contacted,
    resolved,
    rescued,
    rescuedPct,
    avgTimeToResolveMinutes,
    estSavingsInr,
  });
}
