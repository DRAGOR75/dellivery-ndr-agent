import { NextResponse } from "next/server";
import { getActiveLlmProvider } from "@/lib/llm";
import { isEvalHooksEnabled } from "@/lib/eval-auth";

export async function GET() {
  return NextResponse.json({
    ok: true,
    service: "dellivery-ndr-agent",
    llmProvider: getActiveLlmProvider(),
    evalHooksEnabled: isEvalHooksEnabled(),
    timestamp: new Date().toISOString(),
  });
}
