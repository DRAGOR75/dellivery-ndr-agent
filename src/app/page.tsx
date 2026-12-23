import Link from "next/link";
import { ArrowRight, CheckCircle2, Globe, ShieldCheck, Zap } from "lucide-react";

export default function HomePage() {
  return (
    <main className="min-h-screen bg-[#F4F5F7] text-[#172B4D]">
      <header className="border-b border-[#DFE1E6] bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded bg-[#0052CC] text-sm font-bold text-white">
              D
            </div>
            <div>
              <p className="text-sm font-semibold leading-tight">Dellivery NDR Recovery</p>
              <p className="text-xs text-[#5E6C84]">AI Agent &amp; Operations Prototype</p>
            </div>
          </div>
          <Link
            href="/ops"
            className="inline-flex items-center gap-1.5 rounded bg-[#0052CC] px-4 py-2 text-sm font-medium text-white hover:bg-[#0747A6]"
          >
            Open Ops Console
            <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </header>

      <section className="mx-auto max-w-6xl px-6 py-14">
        <div className="rounded-lg border border-[#DFE1E6] bg-white p-8 shadow-sm">
          <span className="inline-block rounded bg-[#DEEBFF] px-2.5 py-1 text-xs font-semibold text-[#0747A6]">
            5-Day FDE Prototype
          </span>
          <h1 className="mt-4 text-3xl font-bold tracking-tight text-[#172B4D]">
            Stop failed COD shipments from turning into ₹150–₹200 RTO losses.
          </h1>
          <p className="mt-3 max-w-2xl text-base text-[#5E6C84]">
            Autonomous multilingual NDR outreach over WhatsApp-style chat, backed by an idempotent TMS client,
            strict PII masking before LLM calls, pincode serviceability checks, and human-in-the-loop takeover.
          </p>

          <div className="mt-6 flex flex-wrap gap-3">
            <Link
              href="/ops"
              className="inline-flex items-center gap-2 rounded bg-[#0052CC] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#0747A6]"
            >
              Launch Ops Console
              <ArrowRight className="h-4 w-4" />
            </Link>
            <a
              href="/api/health"
              className="inline-flex items-center gap-2 rounded border border-[#DFE1E6] bg-white px-5 py-2.5 text-sm font-semibold text-[#172B4D] hover:bg-[#F4F5F7]"
            >
              Check API Health
            </a>
          </div>
        </div>

        <div className="mt-6 grid gap-4 md:grid-cols-4">
          {[
            {
              icon: Globe,
              title: "4 Languages & Scripts",
              desc: "Mirrors English, Hinglish, Devanagari Hindi, and Tamil script verbatim.",
            },
            {
              icon: Zap,
              title: "Idempotent TMS Client",
              desc: "Enforces <30 req/min, exponential backoff, and verifies dropped writes.",
            },
            {
              icon: ShieldCheck,
              title: "PII-Masked & Safe",
              desc: "Masks phones/names/addresses before LLM calls; instant STOP opt-out.",
            },
            {
              icon: CheckCircle2,
              title: "Pincode Serviceability",
              desc: "Validates 6-digit pincodes live before confirming address updates.",
            },
          ].map((card) => {
            const Icon = card.icon;
            return (
              <div key={card.title} className="rounded-lg border border-[#DFE1E6] bg-white p-5">
                <Icon className="h-5 w-5 text-[#0052CC]" />
                <h2 className="mt-3 text-sm font-semibold text-[#172B4D]">{card.title}</h2>
                <p className="mt-1 text-xs leading-relaxed text-[#5E6C84]">{card.desc}</p>
              </div>
            );
          })}
        </div>
      </section>
    </main>
  );
}
