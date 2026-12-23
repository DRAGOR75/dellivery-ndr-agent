import { NextRequest, NextResponse } from "next/server";
import { ConversationState } from "@prisma/client";
import { sendSingleReminder } from "@/lib/agent";
import { prisma } from "@/lib/db";

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const auth = req.headers.get("authorization");
    if (auth !== `Bearer ${secret}`) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  }

  const due = await prisma.conversation.findMany({
    where: {
      state: ConversationState.active,
      humanTakeover: false,
      reminderSent: false,
      lastCustomerReplyAt: null,
      reminderDueAt: { lte: new Date() },
    },
    select: { id: true },
    take: 50,
  });

  let sentCount = 0;
  for (const conv of due) {
    const sent = await sendSingleReminder(conv.id);
    if (sent) sentCount++;
  }

  return NextResponse.json({ checked: due.length, sent: sentCount });
}
