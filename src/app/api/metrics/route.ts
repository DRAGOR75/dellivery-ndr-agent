import { NextResponse } from "next/server";
import { ShipmentStatus } from "@prisma/client";
import { prisma } from "@/lib/db";

const RESCUED_STATUSES: ShipmentStatus[] = [
  ShipmentStatus.rescheduled,
  ShipmentStatus.address_updated,
  ShipmentStatus.converted_prepaid,
];

// Modeled unit cost per contacted shipment (WhatsApp utility template + LLM/infra) in INR
// Used to track Ritu's target of <= INR 10 per rescued shipment
const EST_COST_PER_CONTACTED_INR = 1.5;

export async function GET() {
  const [totalShipments, contacted, resolvedRows, rescued, rtoCount] = await Promise.all([
    prisma.shipment.count(),
    prisma.shipment.count({ where: { firstContactedAt: { not: null } } }),
    prisma.shipment.findMany({
      where: { resolvedAt: { not: null }, firstContactedAt: { not: null } },
      select: { firstContactedAt: true, resolvedAt: true },
    }),
    prisma.shipment.count({ where: { status: { in: RESCUED_STATUSES } } }),
    prisma.shipment.count({ where: { status: ShipmentStatus.rto_confirmed } }),
  ]);

  const resolved = resolvedRows.length;
  const rescuedPct = contacted > 0 ? Math.round((rescued / contacted) * 1000) / 10 : 0;
  const rtoRatePct = contacted > 0 ? Math.round((rtoCount / contacted) * 1000) / 10 : 0;

  let avgTimeToResolveMinutes = 0;
  let medianTimeToResolveMinutes = 0;
  if (resolved > 0) {
    const durationsMin = resolvedRows
      .map((r) => {
        if (!r.firstContactedAt || !r.resolvedAt) return null;
        return Math.max(0, r.resolvedAt.getTime() - r.firstContactedAt.getTime()) / 60_000;
      })
      .filter((v): v is number => v !== null)
      .sort((a, b) => a - b);

    if (durationsMin.length > 0) {
      const total = durationsMin.reduce((sum, m) => sum + m, 0);
      avgTimeToResolveMinutes = Math.round((total / durationsMin.length) * 10) / 10;
      const mid = Math.floor(durationsMin.length / 2);
      const median =
        durationsMin.length % 2 === 1
          ? durationsMin[mid]
          : (durationsMin[mid - 1] + durationsMin[mid]) / 2;
      medianTimeToResolveMinutes = Math.round(median * 10) / 10;
    }
  }

  const estSavingsInr = rescued * 175; // Midpoint of ₹150–₹200 RTO loss
  const estTotalSpendInr = Math.round(contacted * EST_COST_PER_CONTACTED_INR * 10) / 10;
  const estCostPerRescuedInr =
    rescued > 0 ? Math.round((estTotalSpendInr / rescued) * 10) / 10 : 0;

  return NextResponse.json({
    totalShipments,
    contacted,
    resolved,
    rescued,
    rescuedPct,
    rtoCount,
    rtoRatePct,
    avgTimeToResolveMinutes,
    medianTimeToResolveMinutes,
    estSavingsInr,
    estCostPerRescuedInr,
  });
}
