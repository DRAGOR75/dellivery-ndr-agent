import { NextRequest, NextResponse } from "next/server";
import { sendSingleReminder } from "@/lib/agent";

export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const sent = await sendSingleReminder(id);
  return NextResponse.json({ sent });
}
