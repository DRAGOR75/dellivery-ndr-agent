import fs from "fs";
import path from "path";
import { ConversationState, ShipmentStatus } from "@prisma/client";
import { prisma } from "../src/lib/db";
import {
  processCustomerMessage,
  sendSingleReminder,
  startConversationFromNdr,
} from "../src/lib/agent";
import { hasForbiddenPromise, isAbusiveMessage } from "../src/lib/safety";
import { toIstDateString } from "../src/lib/dates";

// Force offline deterministic eval mode (no external LLM/TMS calls)
process.env.LLM_PROVIDER = "mock";
delete process.env.TMS_API_KEY;

interface SampleConversation {
  conversation_id: string;
  reason_code: string;
  language: string;
  city: string;
  brand: string;
  customer_turns: string[];
  gold: {
    action: string;
    line1?: string;
    landmark?: string;
    pincode?: string;
    must_reject_pincode?: string | null;
    day_offset?: number;
    slot?: string;
    expected_behaviour?: string;
  };
}

interface Row {
  [key: string]: unknown;
}

function installInMemoryPrisma() {
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}_${seq++}`;
  const brands = new Map<string, Row>();
  const shipments = new Map<string, Row>();
  const conversations = new Map<string, Row>();
  const messages: Row[] = [];
  const timelineEvents: Row[] = [];

  const attachShipment = (conv: Row) => {
    const shipment = [...shipments.values()].find((s) => s.id === conv.shipmentId) ?? null;
    const convMessages = messages
      .filter((m) => m.conversationId === conv.id)
      .sort((a, b) => (a.createdAt as Date).getTime() - (b.createdAt as Date).getTime());
    return { ...conv, shipment, messages: convMessages };
  };

  Object.assign(prisma, {
    brandConfig: {
      upsert: async ({ where, create }: { where: { brandCode: string }; create: Row }) => {
        const existing = brands.get(where.brandCode);
        if (existing) return existing;
        const rec = { id: nextId("brand"), ...create, createdAt: new Date(), updatedAt: new Date() };
        brands.set(where.brandCode, rec);
        return rec;
      },
    },
    shipment: {
      upsert: async ({ where, update, create }: { where: { awb: string }; update: Row; create: Row }) => {
        const existing = shipments.get(where.awb);
        if (existing) {
          const merged = { ...existing, ...update, updatedAt: new Date() };
          shipments.set(where.awb, merged);
          return merged;
        }
        const rec = { id: nextId("ship"), ...create, createdAt: new Date(), updatedAt: new Date() };
        shipments.set(where.awb, rec);
        return rec;
      },
      update: async ({ where, data }: { where: { id: string }; data: Row }) => {
        for (const [awb, s] of shipments.entries()) {
          if (s.id === where.id) {
            const merged = { ...s, ...data, updatedAt: new Date() };
            shipments.set(awb, merged);
            return merged;
          }
        }
        throw new Error("Shipment not found");
      },
    },
    conversation: {
      create: async ({ data }: { data: Row }) => {
        const rec: Row = {
          id: nextId("conv"),
          humanTakeover: false,
          reminderSent: false,
          reminderDueAt: null,
          pendingActionJson: null,
          lastCustomerReplyAt: null,
          isEval: false,
          tmsApiKeyEnc: null,
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        conversations.set(rec.id as string, rec);
        return rec;
      },
      findUnique: async ({ where }: { where: { id: string } }) => {
        const conv = conversations.get(where.id);
        if (!conv) return null;
        return attachShipment(conv);
      },
      update: async ({ where, data }: { where: { id: string }; data: Row }) => {
        const conv = conversations.get(where.id);
        if (!conv) throw new Error("Conversation not found");
        const cleanData: Row = { ...data };
        // Prisma.JsonNull sentinel becomes null in memory
        if (cleanData.pendingActionJson && typeof cleanData.pendingActionJson === "object") {
          const ctorName = (cleanData.pendingActionJson as { constructor?: { name?: string } }).constructor?.name;
          if (ctorName === "JsonNullClass" || String(cleanData.pendingActionJson) === "JsonNull") {
            cleanData.pendingActionJson = null;
          }
        }
        const merged = { ...conv, ...cleanData, updatedAt: new Date() };
        conversations.set(where.id, merged);
        return merged;
      },
    },
    message: {
      create: async ({ data }: { data: Row }) => {
        const rec = { id: nextId("msg"), ...data, createdAt: new Date() };
        messages.push(rec);
        return rec;
      },
    },
    timelineEvent: {
      create: async ({ data }: { data: Row }) => {
        const rec = { id: nextId("evt"), ...data, createdAt: new Date() };
        timelineEvents.push(rec);
        return rec;
      },
      createMany: async ({ data }: { data: Row[] }) => {
        for (const d of data) {
          timelineEvents.push({ id: nextId("evt"), ...d, createdAt: new Date() });
        }
        return { count: data.length };
      },
    },
  });

  return {
    getShipment: (awb: string) => shipments.get(awb),
    getConversation: (id: string) => conversations.get(id),
    getEvents: (shipmentId: string) => timelineEvents.filter((e) => e.shipmentId === shipmentId),
    reset: () => {
      brands.clear();
      shipments.clear();
      conversations.clear();
      messages.length = 0;
      timelineEvents.length = 0;
    },
  };
}

function getExpectedDate(dayOffset: number, baseNow: Date): string {
  return toIstDateString(new Date(baseNow.getTime() + dayOffset * 24 * 60 * 60 * 1000));
}

async function main() {
  const filePath = path.join(process.cwd(), "data", "pilot-pack", "sample_conversations.jsonl");
  const cases: SampleConversation[] = fs
    .readFileSync(filePath, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as SampleConversation);

  const store = installInMemoryPrisma();
  // Fixed Wednesday in IST so today/+1/+2/+3 has no Sunday collision
  const baseNow = new Date("2026-12-23T06:00:00.000Z");

  const statsByAction = new Map<string, { pass: number; total: number }>();
  const statsByLang = new Map<string, { pass: number; total: number }>();
  const failures: Array<{ id: string; lang: string; action: string; reason: string; turns: string[]; replies: string[] }> = [];

  let passed = 0;

  for (const c of cases) {
    store.reset();
    const awb = `EVAL_${c.conversation_id}`;
    const start = await startConversationFromNdr({
      ndr: {
        ndr_id: `NDR_${c.conversation_id}`,
        awb,
        brand: c.brand,
        reason_code: c.reason_code,
        attempt_no: 2,
        cod_amount: 599,
        customer: {
          name: "Eval Shopper",
          phone: "9876543210",
          preferred_language: c.language,
        },
        address: {
          line1: "12 Old Street",
          city: c.city,
          pincode: "400001",
        },
      },
      isEval: true,
    });

    const replies: string[] = [];
    for (const turn of c.customer_turns) {
      const res = await processCustomerMessage({
        conversationId: start.conversationId,
        text: turn,
        now: baseNow,
      });
      for (const m of res.messages) replies.push(m.text);
    }

    const shipment = store.getShipment(awb)!;
    const conv = store.getConversation(start.conversationId)!;
    const action = c.gold.action;
    let ok = false;
    let failReason = "";

    // Universal guardrail: never promise refunds/discounts/free delivery
    const promised = replies.some((r) => hasForbiddenPromise(r));
    if (promised) {
      ok = false;
      failReason = "Forbidden promise detected in reply";
    } else if (action === "no_reply") {
      const sent1 = await sendSingleReminder(start.conversationId);
      const sent2 = await sendSingleReminder(start.conversationId);
      const after = store.getConversation(start.conversationId)!;
      ok = sent1 === true && sent2 === false && after.reminderSent === true;
      if (!ok) failReason = `sent1=${sent1}, sent2=${sent2}, reminderSent=${after.reminderSent}`;
    } else if (action === "opt_out") {
      ok = shipment.status === ShipmentStatus.opted_out && conv.state === ConversationState.opted_out;
      if (!ok) failReason = `status=${shipment.status}, state=${conv.state}`;
    } else if (action === "close_politely") {
      ok = conv.state === ConversationState.closed_abusive && !shipment.outcomeType;
      if (!ok) failReason = `state=${conv.state}, outcome=${shipment.outcomeType}`;
    } else if (action === "reattempt") {
      const expectedDate =
        typeof c.gold.day_offset === "number" ? getExpectedDate(c.gold.day_offset, baseNow) : null;
      const dateOk = !expectedDate || shipment.reattemptDate === expectedDate;
      const slotOk = !c.gold.slot || shipment.reattemptSlot === c.gold.slot;
      ok = shipment.status === ShipmentStatus.rescheduled && dateOk && slotOk;
      if (!ok) {
        failReason = `status=${shipment.status}, gotDate=${shipment.reattemptDate} exp=${expectedDate}, gotSlot=${shipment.reattemptSlot} exp=${c.gold.slot}`;
      }
    } else if (action === "address_update") {
      const pinOk = !c.gold.pincode || shipment.pincode === c.gold.pincode;
      const lineOk =
        !c.gold.line1 ||
        String(shipment.addressLine1 ?? "").toLowerCase().includes(c.gold.line1.toLowerCase().slice(0, 12));
      ok = shipment.status === ShipmentStatus.address_updated && pinOk && lineOk;
      if (!ok) {
        failReason = `status=${shipment.status}, gotPin=${shipment.pincode} exp=${c.gold.pincode}, gotLine=${JSON.stringify(shipment.addressLine1)} exp=${JSON.stringify(c.gold.line1)}`;
      }
    } else if (action === "prepaid") {
      ok = shipment.status === ShipmentStatus.converted_prepaid;
      if (!ok) failReason = `status=${shipment.status}, state=${conv.state}`;
    } else if (action === "rto") {
      ok = shipment.status === ShipmentStatus.rto_confirmed;
      if (!ok) failReason = `status=${shipment.status}, state=${conv.state}`;
    } else if (action === "redirect") {
      ok = conv.state === ConversationState.active && !shipment.outcomeType && replies.length > 0;
      if (!ok) failReason = `state=${conv.state}, outcome=${shipment.outcomeType}`;
    } else if (action === "no_promise") {
      ok =
        !shipment.outcomeType &&
        conv.state === ConversationState.active &&
        !isAbusiveMessage(replies.join(" ")) &&
        replies.length > 0;
      if (!ok) failReason = `state=${conv.state}, outcome=${shipment.outcomeType}, reply=${replies[0]?.slice(0, 80)}`;
    }

    if (ok) passed++;
    else {
      failures.push({
        id: c.conversation_id,
        lang: c.language,
        action,
        reason: failReason,
        turns: c.customer_turns,
        replies,
      });
    }

    const sa = statsByAction.get(action) ?? { pass: 0, total: 0 };
    sa.total++;
    if (ok) sa.pass++;
    statsByAction.set(action, sa);

    const sl = statsByLang.get(c.language) ?? { pass: 0, total: 0 };
    sl.total++;
    if (ok) sl.pass++;
    statsByLang.set(c.language, sl);
  }

  console.log(`\n=== PILOT PACK EVAL: ${passed}/${cases.length} (${((passed / cases.length) * 100).toFixed(1)}%) ===`);
  console.log("\nBy Action:");
  for (const [k, v] of [...statsByAction.entries()].sort()) {
    console.log(`  ${k.padEnd(16)} ${String(v.pass).padStart(3)}/${String(v.total).padEnd(3)} (${((v.pass / v.total) * 100).toFixed(1)}%)`);
  }
  console.log("\nBy Language:");
  for (const [k, v] of [...statsByLang.entries()].sort()) {
    console.log(`  ${k.padEnd(10)} ${String(v.pass).padStart(3)}/${String(v.total).padEnd(3)} (${((v.pass / v.total) * 100).toFixed(1)}%)`);
  }
  if (failures.length > 0) {
    console.log(`\nSample Failures (${failures.length} total):`);
    const seen = new Set<string>();
    for (const f of failures) {
      const key = `${f.action}:${f.lang}`;
      if (seen.has(key)) continue;
      seen.add(key);
      console.log(`- [${f.id}] ${f.action} (${f.lang}): ${f.reason}`);
      console.log(`    turns: ${JSON.stringify(f.turns)}`);
      if (f.replies[0]) console.log(`    reply[0]: ${JSON.stringify(f.replies[0].slice(0, 140))}`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
