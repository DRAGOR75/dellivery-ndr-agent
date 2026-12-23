"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, CheckCheck, Send } from "lucide-react";

interface ChatMessage {
  id: string;
  role: string;
  text: string;
  createdAt: string;
}

interface ConversationData {
  id: string;
  state: string;
  language: string;
  humanTakeover: boolean;
  shipment: {
    awb: string;
    brandName: string | null;
    codAmountInr: number | null;
    status: string;
    paymentMode: string;
    pincode: string | null;
  };
  messages: ChatMessage[];
}

const QUICK_REPLIES = [
  "Tomorrow evening",
  "Kal subah delivery karo",
  "कल शाम को भेज दीजिए",
  "நாளை காலை டெலிவரி செய்யவும்",
  "Flat 402, MG Road, Near Metro, 400013",
  "Switch to prepaid",
  "STOP",
];

export function WhatsAppChat({ conversationId }: { conversationId: string }) {
  const [data, setData] = useState<ConversationData | null>(null);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/conversations/${conversationId}`, { cache: "no-store" });
    if (!res.ok) return;
    const json = (await res.json()) as ConversationData;
    setData(json);
  }, [conversationId]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [data?.messages.length]);

  const sendMessage = async (text: string) => {
    if (!text.trim() || sending) return;
    setSending(true);
    setInput("");
    try {
      await fetch(`/api/conversations/${conversationId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: text.trim(), sender: "customer" }),
      });
      await load();
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#E5DDD5] p-0 sm:p-4">
      <div className="flex h-screen w-full max-w-md flex-col overflow-hidden bg-[#EFEAE2] shadow-xl sm:h-[740px] sm:rounded-xl sm:border sm:border-[#D1D7DB]">
        {/* WhatsApp Header */}
        <header className="flex items-center gap-3 bg-[#075E54] px-4 py-3 text-white">
          <Link href="/ops" className="rounded-full p-1 hover:bg-white/10" title="Back to Ops Console">
            <ArrowLeft className="h-5 w-5" />
          </Link>
          <div className="flex h-9 w-9 items-center justify-center rounded-full bg-[#25D366] text-sm font-bold text-[#075E54]">
            D
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold">
              Dellivery Support · {data?.shipment.brandName ?? "Order"}
            </p>
            <p className="truncate text-[11px] text-white/80">
              {data ? `${data.shipment.awb} · ₹${data.shipment.codAmountInr ?? 0} ${data.shipment.paymentMode}` : "Connecting…"}
            </p>
          </div>
          {data?.humanTakeover && (
            <span className="rounded bg-[#FFAB00] px-2 py-0.5 text-[10px] font-semibold text-[#172B4D]">
              Live Agent
            </span>
          )}
        </header>

        {/* Chat Messages */}
        <div className="flex-1 space-y-2 overflow-y-auto px-3 py-4">
          {data?.messages.map((m) => {
            const isCustomer = m.role === "customer";
            return (
              <div key={m.id} className={`flex ${isCustomer ? "justify-end" : "justify-start"}`}>
                <div
                  className={`max-w-[82%] rounded-lg px-3 py-2 text-[13px] leading-snug shadow-sm ${
                    isCustomer ? "bg-[#D9FDD3] text-[#111B21]" : "bg-white text-[#111B21]"
                  }`}
                >
                  {m.role === "human_ops" && (
                    <p className="mb-0.5 text-[10px] font-semibold text-[#0052CC]">Human Support Agent</p>
                  )}
                  <p className="whitespace-pre-wrap">{m.text}</p>
                  <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-[#667781]">
                    <span>
                      {new Date(m.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </span>
                    {isCustomer && <CheckCheck className="h-3.5 w-3.5 text-[#53BDEB]" />}
                  </div>
                </div>
              </div>
            );
          })}
          <div ref={bottomRef} />
        </div>

        {/* Quick Reply Chips */}
        <div className="flex gap-1.5 overflow-x-auto border-t border-[#D1D7DB] bg-[#F0F2F5] px-3 py-2">
          {QUICK_REPLIES.map((chip) => (
            <button
              type="button"
              key={chip}
              onClick={() => sendMessage(chip)}
              className="shrink-0 rounded-full border border-[#D1D7DB] bg-white px-2.5 py-1 text-[11px] text-[#111B21] hover:bg-[#E7FCE3]"
            >
              {chip}
            </button>
          ))}
        </div>

        {/* Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendMessage(input);
          }}
          className="flex items-center gap-2 bg-[#F0F2F5] px-3 py-2.5"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Type a message (EN / Hinglish / हिंदी / தமிழ்)…"
            disabled={data?.state === "opted_out"}
            className="flex-1 rounded-full border border-white bg-white px-4 py-2 text-sm text-[#111B21] focus:outline-none disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={sending || !input.trim() || data?.state === "opted_out"}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-[#00A884] text-white hover:bg-[#008F6F] disabled:opacity-50"
            aria-label="Send message"
          >
            <Send className="h-4 w-4" />
          </button>
        </form>
      </div>
    </div>
  );
}
