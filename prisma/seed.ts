import { PrismaClient, Language, FailureReason, ShipmentStatus, ConversationState, MessageRole, TimelineEventType } from "@prisma/client";

const prisma = new PrismaClient();

const BRANDS: Array<{ code: string; name: string; lang: Language }> = [
  { code: "wakefit", name: "Wakefit", lang: "en" },
  { code: "plum", name: "Plum", lang: "en" },
  { code: "boat", name: "boAt", lang: "hinglish" },
  { code: "mamaearth", name: "Mamaearth", lang: "hi" },
  { code: "snitch", name: "Snitch", lang: "en" },
  { code: "bewakoof", name: "Bewakoof", lang: "hinglish" },
  { code: "sugar", name: "Sugar Cosmetics", lang: "en" },
  { code: "souled-store", name: "The Souled Store", lang: "en" },
  { code: "lenskart-lite", name: "Lenskart Lite", lang: "ta" },
  { code: "bombay-shaving", name: "Bombay Shaving Co", lang: "en" },
];

async function main() {
  const brandMap = new Map<string, string>();
  for (const b of BRANDS) {
    const rec = await prisma.brandConfig.upsert({
      where: { brandCode: b.code },
      update: { displayName: b.name, defaultLanguage: b.lang },
      create: {
        brandCode: b.code,
        displayName: b.name,
        defaultLanguage: b.lang,
        reminderDelayHours: 4,
        allowPrepaidSwitch: true,
        toneGuidelines: "Warm, concise, helpful WhatsApp tone. Never promise refunds or discounts.",
      },
    });
    brandMap.set(b.name, rec.id);
  }

  const samples = [
    {
      awb: "DLVSEED10001",
      brand: "Wakefit",
      reason: FailureReason.unreachable,
      rawReason: "CUSTOMER_NOT_REACHABLE",
      lang: Language.en,
      status: ShipmentStatus.rescheduled,
      convState: ConversationState.resolved,
      name: "Kavya Sharma",
      phone: "9876543210",
      line1: "108, Civil Lines",
      city: "Mumbai",
      pincode: "400013",
      cod: 799,
      outcomeType: "reattempt",
      reattemptSlot: "evening",
      minutesToResolve: 18,
    },
    {
      awb: "DLVSEED10002",
      brand: "Mamaearth",
      reason: FailureReason.wrong_address,
      rawReason: "ADDRESS_ISSUE",
      lang: Language.hi,
      status: ShipmentStatus.awaiting_confirmation,
      convState: ConversationState.awaiting_confirmation,
      name: "Rohit Verma",
      phone: "9811122233",
      line1: "42, Shakti Nagar",
      city: "Delhi",
      pincode: "110033",
      cod: 549,
      outcomeType: null,
      reattemptSlot: null,
      minutesToResolve: null,
    },
    {
      awb: "DLVSEED10003",
      brand: "Lenskart Lite",
      reason: FailureReason.unreachable,
      rawReason: "CUSTOMER_NOT_REACHABLE",
      lang: Language.ta,
      status: ShipmentStatus.contacted,
      convState: ConversationState.active,
      name: "Arjun Krishnan",
      phone: "9444012345",
      line1: "19, Anna Nagar West",
      city: "Chennai",
      pincode: "600040",
      cod: 1299,
      outcomeType: null,
      reattemptSlot: null,
      minutesToResolve: null,
    },
    {
      awb: "DLVSEED10004",
      brand: "boAt",
      reason: FailureReason.refused,
      rawReason: "CUSTOMER_REFUSED",
      lang: Language.hinglish,
      status: ShipmentStatus.rto_confirmed,
      convState: ConversationState.closed_refused,
      name: "Priya Nair",
      phone: "9900112233",
      line1: "88, Koramangala 4th Block",
      city: "Bengaluru",
      pincode: "560034",
      cod: 1499,
      outcomeType: "rto",
      reattemptSlot: null,
      minutesToResolve: 9,
    },
  ];

  const now = Date.now();
  for (const s of samples) {
    const contactedAt = new Date(now - 60 * 60 * 1000);
    const resolvedAt = s.minutesToResolve
      ? new Date(contactedAt.getTime() + s.minutesToResolve * 60 * 1000)
      : null;

    const shipment = await prisma.shipment.upsert({
      where: { awb: s.awb },
      update: {},
      create: {
        awb: s.awb,
        brandId: brandMap.get(s.brand) ?? null,
        brandName: s.brand,
        failureReason: s.reason,
        rawReasonCode: s.rawReason,
        attemptNo: 2,
        attemptedAt: new Date(now - 3 * 60 * 60 * 1000),
        language: s.lang,
        status: s.status,
        customerName: s.name,
        customerPhone: s.phone,
        addressLine1: s.line1,
        city: s.city,
        pincode: s.pincode,
        codAmountInr: s.cod,
        outcomeType: s.outcomeType,
        reattemptSlot: s.reattemptSlot,
        firstContactedAt: contactedAt,
        resolvedAt,
        itemsJson: [{ sku: "SKU1001", name: "Sample Item", qty: 1 }],
      },
    });

    const existingConv = await prisma.conversation.findFirst({ where: { shipmentId: shipment.id } });
    if (!existingConv) {
      const conv = await prisma.conversation.create({
        data: {
          shipmentId: shipment.id,
          state: s.convState,
          language: s.lang,
          reminderDueAt: s.convState === ConversationState.active ? new Date(now + 3 * 60 * 60 * 1000) : null,
        },
      });

      await prisma.message.createMany({
        data: [
          {
            conversationId: conv.id,
            role: MessageRole.agent,
            text: `Hi! We attempted your ${s.brand} COD order (${s.awb}, ₹${s.cod}). When would you like us to re-attempt delivery?`,
            maskedText: `Hi! We attempted your ${s.brand} COD order (${s.awb}, ₹${s.cod}). When would you like us to re-attempt delivery?`,
          },
        ],
      });

      await prisma.timelineEvent.createMany({
        data: [
          {
            shipmentId: shipment.id,
            conversationId: conv.id,
            type: TimelineEventType.ndr_received,
            summary: `NDR received for ${s.awb} (${s.rawReason})`,
          },
          {
            shipmentId: shipment.id,
            conversationId: conv.id,
            type: TimelineEventType.message_sent,
            summary: `Opening message sent in ${s.lang}`,
          },
        ],
      });
    }
  }

  console.log(`Seeded ${BRANDS.length} brands and ${samples.length} sample shipments.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
