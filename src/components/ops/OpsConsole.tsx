"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Bell,
  Clock,
  ExternalLink,
  Filter,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldAlert,
  TrendingUp,
  UserCheck,
  Users,
} from "lucide-react";

interface Metrics {
  totalShipments: number;
  contacted: number;
  resolved: number;
  rescued: number;
  rescuedPct: number;
  rtoCount: number;
  rtoRatePct: number;
  avgTimeToResolveMinutes: number;
  medianTimeToResolveMinutes: number;
  estSavingsInr: number;
  estCostPerRescuedInr: number;
}

interface ShipmentRow {
  id: string;
  awb: string;
  brandName: string | null;
  failureReason: string;
  rawReasonCode: string | null;
  language: string;
  status: string;
  city: string | null;
  pincode: string | null;
  codAmountInr: number | null;
  paymentMode: string;
  outcomeType: string | null;
  reattemptDate: string | null;
  reattemptSlot: string | null;
  pincodeServiceable: boolean | null;
  updatedAt: string;
  latestConversation: {
    id: string;
    state: string;
    language: string;
    humanTakeover: boolean;
    reminderSent: boolean;
  } | null;
  eventCount: number;
}

interface ShipmentDetail {
  shipment: {
    awb: string;
    brandName: string | null;
    failureReason: string;
    rawReasonCode: string | null;
    courierRemark: string | null;
    language: string;
    status: string;
    city: string | null;
    pincode: string | null;
    codAmountInr: number | null;
    paymentMode: string;
    reattemptDate: string | null;
    reattemptSlot: string | null;
    pincodeServiceable: boolean | null;
    customerNameMasked: string | null;
    customerPhoneMasked: string | null;
    addressMasked: string | null;
  };
  conversation: {
    id: string;
    state: string;
    language: string;
    humanTakeover: boolean;
    reminderSent: boolean;
    messages: Array<{
      id: string;
      role: string;
      text: string;
      maskedText: string | null;
      createdAt: string;
    }>;
  } | null;
  timelineEvents: Array<{
    id: string;
    type: string;
    summary: string;
    payload: Record<string, unknown> | null;
    createdAt: string;
  }>;
}

const STATUS_BADGE: Record<string, string> = {
  ndr_open: "bg-[#F4F5F7] text-[#42526E]",
  contacted: "bg-[#DEEBFF] text-[#0747A6]",
  awaiting_confirmation: "bg-[#FFFAE6] text-[#974F0C]",
  rescheduled: "bg-[#E3FCEF] text-[#006644]",
  address_updated: "bg-[#E3FCEF] text-[#006644]",
  converted_prepaid: "bg-[#E3FCEF] text-[#006644]",
  rto_confirmed: "bg-[#FFEBE6] text-[#BF2600]",
  opted_out: "bg-[#EAE6FF] text-[#403294]",
  closed: "bg-[#F4F5F7] text-[#5E6C84]",
};

const EVENT_BADGE: Record<string, string> = {
  ndr_received: "bg-[#FFEBE6] text-[#BF2600]",
  message_sent: "bg-[#DEEBFF] text-[#0747A6]",
  customer_replied: "bg-[#E3FCEF] text-[#006644]",
  reminder_sent: "bg-[#FFFAE6] text-[#974F0C]",
  pincode_checked: "bg-[#EAE6FF] text-[#403294]",
  tms_updated: "bg-[#00875A] text-white",
  human_takeover: "bg-[#FF8B00] text-white",
  opted_out: "bg-[#42526E] text-white",
};

const LANG_LABEL: Record<string, string> = {
  en: "EN",
  hi: "हिंदी",
  hinglish: "Hinglish",
  ta: "தமிழ்",
};

export function OpsConsole() {
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [shipments, setShipments] = useState<ShipmentRow[]>([]);
  const [brands, setBrands] = useState<string[]>([]);
  const [selectedAwb, setSelectedAwb] = useState<string | null>(null);
  const [detail, setDetail] = useState<ShipmentDetail | null>(null);

  const [statusFilter, setStatusFilter] = useState("all");
  const [reasonFilter, setReasonFilter] = useState("all");
  const [langFilter, setLangFilter] = useState("all");
  const [brandFilter, setBrandFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");

  const [opsReply, setOpsReply] = useState("");
  const [loadingList, setLoadingList] = useState(false);
  const [sendingReply, setSendingReply] = useState(false);
  const [togglingTakeover, setTogglingTakeover] = useState(false);
  const [sendingReminder, setSendingReminder] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fetchMetricsAndList = useCallback(async () => {
    setLoadingList(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams();
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (reasonFilter !== "all") params.set("reason", reasonFilter);
      if (langFilter !== "all") params.set("language", langFilter);
      if (brandFilter !== "all") params.set("brand", brandFilter);
      if (searchQuery.trim()) params.set("q", searchQuery.trim());

      const [mRes, sRes] = await Promise.all([
        fetch("/api/metrics", { cache: "no-store" }),
        fetch(`/api/shipments?${params.toString()}`, { cache: "no-store" }),
      ]);

      if (!mRes.ok || !sRes.ok) {
        throw new Error("Database not connected or API returned an error.");
      }

      const mJson = (await mRes.json()) as Metrics;
      const sJson = (await sRes.json()) as { shipments: ShipmentRow[]; brands: string[] };

      setMetrics(mJson);
      setShipments(sJson.shipments);
      setBrands(sJson.brands);
      if (!selectedAwb && sJson.shipments.length > 0) {
        setSelectedAwb(sJson.shipments[0].awb);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load ops data");
    } finally {
      setLoadingList(false);
    }
  }, [statusFilter, reasonFilter, langFilter, brandFilter, searchQuery, selectedAwb]);

  const fetchDetail = useCallback(async (awb: string) => {
    try {
      const res = await fetch(`/api/shipments/${encodeURIComponent(awb)}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as ShipmentDetail;
      setDetail(data);
    } catch {
      // ignore transient errors during refresh
    }
  }, []);

  useEffect(() => {
    fetchMetricsAndList();
  }, [fetchMetricsAndList]);

  useEffect(() => {
    if (selectedAwb) {
      fetchDetail(selectedAwb);
    } else {
      setDetail(null);
    }
  }, [selectedAwb, fetchDetail]);

  const handleToggleTakeover = async () => {
    const conv = detail?.conversation;
    if (!conv) return;
    setTogglingTakeover(true);
    try {
      const res = await fetch(`/api/conversations/${conv.id}/takeover`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !conv.humanTakeover }),
      });
      if (res.ok && selectedAwb) {
        await Promise.all([fetchDetail(selectedAwb), fetchMetricsAndList()]);
      }
    } finally {
      setTogglingTakeover(false);
    }
  };

  const handleSendOpsReply = async (e: React.FormEvent) => {
    e.preventDefault();
    const conv = detail?.conversation;
    if (!conv || !opsReply.trim()) return;
    setSendingReply(true);
    try {
      const res = await fetch(`/api/conversations/${conv.id}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: opsReply.trim(), sender: "human_ops" }),
      });
      if (res.ok && selectedAwb) {
        setOpsReply("");
        await fetchDetail(selectedAwb);
      }
    } finally {
      setSendingReply(false);
    }
  };

  const handleSendReminder = async () => {
    const conv = detail?.conversation;
    if (!conv) return;
    setSendingReminder(true);
    try {
      const res = await fetch(`/api/conversations/${conv.id}/reminder`, { method: "POST" });
      if (res.ok && selectedAwb) {
        await fetchDetail(selectedAwb);
      }
    } finally {
      setSendingReminder(false);
    }
  };

  const conv = detail?.conversation ?? null;

  return (
    <div className="min-h-screen bg-[#F4F5F7] text-[#172B4D]">
      {/* Header */}
      <header className="sticky top-0 z-20 border-b border-[#DFE1E6] bg-white">
        <div className="mx-auto flex max-w-[1600px] items-center justify-between px-5 py-3">
          <div className="flex items-center gap-3">
            <Link href="/" className="flex h-8 w-8 items-center justify-center rounded bg-[#0052CC] text-sm font-bold text-white">
              D
            </Link>
            <div>
              <h1 className="text-sm font-semibold text-[#172B4D]">Dellivery NDR Ops Console</h1>
              <p className="text-xs text-[#5E6C84]">Live COD recovery queue, PII-masked logs &amp; human takeover</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                fetchMetricsAndList();
                if (selectedAwb) fetchDetail(selectedAwb);
              }}
              className="inline-flex items-center gap-1.5 rounded border border-[#DFE1E6] bg-white px-3 py-1.5 text-xs font-medium text-[#172B4D] hover:bg-[#F4F5F7]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1600px] px-5 py-5">
        {errorMsg && (
          <div className="mb-4 flex items-center gap-2 rounded border border-[#FFBDAD] bg-[#FFEBE6] px-4 py-2.5 text-xs text-[#BF2600]">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* KPI Cards */}
        <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-[#DFE1E6] bg-white p-4">
            <div className="flex items-center justify-between text-xs font-medium text-[#5E6C84]">
              <span>Contacted</span>
              <Users className="h-4 w-4 text-[#0052CC]" />
            </div>
            <p className="mt-2 text-2xl font-bold text-[#172B4D]">{metrics?.contacted ?? "—"}</p>
            <p className="mt-0.5 text-xs text-[#5E6C84]">{metrics?.totalShipments ?? 0} total NDR shipments</p>
          </div>

          <div className="rounded-lg border border-[#DFE1E6] bg-white p-4">
            <div className="flex items-center justify-between text-xs font-medium text-[#5E6C84]">
              <span>Resolved</span>
              <MessageSquare className="h-4 w-4 text-[#0052CC]" />
            </div>
            <p className="mt-2 text-2xl font-bold text-[#172B4D]">{metrics?.resolved ?? "—"}</p>
            <p className="mt-0.5 text-xs text-[#5E6C84]">Closed with structured outcome</p>
          </div>

          <div className="rounded-lg border border-[#DFE1E6] bg-white p-4">
            <div className="flex items-center justify-between text-xs font-medium text-[#5E6C84]">
              <span>Rescued %</span>
              <TrendingUp className="h-4 w-4 text-[#00875A]" />
            </div>
            <p className="mt-2 text-2xl font-bold text-[#006644]">
              {metrics ? `${metrics.rescuedPct}%` : "—"}
            </p>
            <p className="mt-0.5 text-xs text-[#5E6C84]">
              {metrics?.rescued ?? 0} rescued · RTO {metrics ? `${metrics.rtoRatePct}%` : "—"} (target &lt;24%)
            </p>
          </div>

          <div className="rounded-lg border border-[#DFE1E6] bg-white p-4">
            <div className="flex items-center justify-between text-xs font-medium text-[#5E6C84]">
              <span>Median Resolve / Cost</span>
              <Clock className="h-4 w-4 text-[#0052CC]" />
            </div>
            <p className="mt-2 text-2xl font-bold text-[#172B4D]">
              {metrics ? `${metrics.medianTimeToResolveMinutes}m` : "—"}
              <span className="ml-2 text-sm font-medium text-[#5E6C84]">
                {metrics ? `· ₹${metrics.estCostPerRescuedInr}/rescued` : ""}
              </span>
            </p>
            <p className="mt-0.5 text-xs text-[#5E6C84]">
              Target &lt;120m · ≤₹10/rescued · est. ₹{(metrics?.estSavingsInr ?? 0).toLocaleString("en-IN")} saved
            </p>
          </div>
        </section>

        {/* Filter Bar */}
        <section className="mt-4 flex flex-wrap items-center gap-2.5 rounded-lg border border-[#DFE1E6] bg-white px-4 py-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#5E6C84]">
            <Filter className="h-3.5 w-3.5" />
            Filters
          </div>
          <input
            type="text"
            placeholder="Search AWB, brand, pincode…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-56 rounded border border-[#DFE1E6] bg-[#FAFBFC] px-2.5 py-1.5 text-xs text-[#172B4D] focus:border-[#0052CC] focus:bg-white focus:outline-none"
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded border border-[#DFE1E6] bg-white px-2.5 py-1.5 text-xs text-[#172B4D]"
          >
            <option value="all">All Statuses</option>
            <option value="ndr_open">NDR Open</option>
            <option value="contacted">Contacted</option>
            <option value="awaiting_confirmation">Awaiting Confirmation</option>
            <option value="rescheduled">Rescheduled</option>
            <option value="address_updated">Address Updated</option>
            <option value="converted_prepaid">Converted Prepaid</option>
            <option value="rto_confirmed">RTO Confirmed</option>
            <option value="opted_out">Opted Out</option>
            <option value="closed">Closed</option>
          </select>
          <select
            value={reasonFilter}
            onChange={(e) => setReasonFilter(e.target.value)}
            className="rounded border border-[#DFE1E6] bg-white px-2.5 py-1.5 text-xs text-[#172B4D]"
          >
            <option value="all">All Failure Reasons</option>
            <option value="unreachable">Unreachable</option>
            <option value="wrong_address">Wrong Address</option>
            <option value="not_ordered">Not Ordered</option>
            <option value="refused">Refused</option>
            <option value="cod_not_ready">COD Not Ready</option>
            <option value="future_delivery">Future Delivery</option>
          </select>
          <select
            value={langFilter}
            onChange={(e) => setLangFilter(e.target.value)}
            className="rounded border border-[#DFE1E6] bg-white px-2.5 py-1.5 text-xs text-[#172B4D]"
          >
            <option value="all">All Languages</option>
            <option value="en">English</option>
            <option value="hinglish">Hinglish</option>
            <option value="hi">Hindi (हिंदी)</option>
            <option value="ta">Tamil (தமிழ்)</option>
          </select>
          <select
            value={brandFilter}
            onChange={(e) => setBrandFilter(e.target.value)}
            className="rounded border border-[#DFE1E6] bg-white px-2.5 py-1.5 text-xs text-[#172B4D]"
          >
            <option value="all">All Brands</option>
            {brands.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </section>

        {/* Main 3-Pane Split */}
        <section className="mt-4 grid gap-4 lg:grid-cols-12">
          {/* Shipment Queue */}
          <div className="overflow-hidden rounded-lg border border-[#DFE1E6] bg-white lg:col-span-4">
            <div className="border-b border-[#DFE1E6] px-4 py-2.5">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-[#5E6C84]">
                Shipments ({shipments.length})
              </h2>
            </div>
            <div className="max-h-[620px] overflow-y-auto divide-y divide-[#EBECF0]">
              {shipments.length === 0 ? (
                <p className="p-6 text-center text-xs text-[#5E6C84]">
                  No shipments match the current filters. Run <code className="rounded bg-[#F4F5F7] px-1">npm run db:seed</code> or sync from TMS.
                </p>
              ) : (
                shipments.map((s) => {
                  const active = s.awb === selectedAwb;
                  return (
                    <button
                      type="button"
                      key={s.id}
                      onClick={() => setSelectedAwb(s.awb)}
                      className={`w-full px-4 py-3 text-left transition-colors ${
                        active ? "bg-[#DEEBFF]/60 border-l-2 border-[#0052CC]" : "hover:bg-[#FAFBFC]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-semibold text-[#172B4D]">{s.awb}</span>
                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${STATUS_BADGE[s.status] ?? "bg-[#F4F5F7] text-[#42526E]"}`}>
                          {s.status.replaceAll("_", " ")}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center justify-between text-xs text-[#5E6C84]">
                        <span>
                          {s.brandName ?? "Unknown"} · {s.failureReason.replaceAll("_", " ")}
                        </span>
                        <span className="rounded bg-[#F4F5F7] px-1.5 py-0.5 text-[10px] font-medium text-[#172B4D]">
                          {LANG_LABEL[s.language] ?? s.language}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-[11px] text-[#5E6C84]">
                        <span>₹{s.codAmountInr ?? 0}</span>
                        <span>·</span>
                        <span>{s.pincode ?? "—"}</span>
                        {s.latestConversation?.humanTakeover && (
                          <span className="ml-auto rounded bg-[#FF8B00] px-1.5 py-0.5 text-[10px] font-semibold text-white">
                            Human Takeover
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Conversation Panel */}
          <div className="flex flex-col overflow-hidden rounded-lg border border-[#DFE1E6] bg-white lg:col-span-5">
            {!detail || !conv ? (
              <div className="flex h-[620px] items-center justify-center p-6 text-xs text-[#5E6C84]">
                Select a shipment to inspect its conversation and controls.
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#DFE1E6] px-4 py-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-bold text-[#172B4D]">{detail.shipment.awb}</span>
                      <span className="rounded bg-[#F4F5F7] px-1.5 py-0.5 text-[10px] font-semibold text-[#42526E]">
                        {LANG_LABEL[conv.language] ?? conv.language}
                      </span>
                      <span className="rounded bg-[#DEEBFF] px-1.5 py-0.5 text-[10px] font-semibold text-[#0747A6]">
                        {conv.state.replaceAll("_", " ")}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-[#5E6C84]">
                      {detail.shipment.brandName} · ₹{detail.shipment.codAmountInr ?? 0} ({detail.shipment.paymentMode}) ·{" "}
                      {detail.shipment.pincode ?? "—"}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={sendingReminder || conv.reminderSent}
                      onClick={handleSendReminder}
                      className="inline-flex items-center gap-1 rounded border border-[#DFE1E6] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#172B4D] hover:bg-[#F4F5F7] disabled:opacity-40"
                    >
                      <Bell className="h-3.5 w-3.5" />
                      {conv.reminderSent ? "Reminder Sent" : "Send Reminder"}
                    </button>

                    <button
                      type="button"
                      disabled={togglingTakeover}
                      onClick={handleToggleTakeover}
                      className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-[11px] font-semibold transition-colors ${
                        conv.humanTakeover
                          ? "bg-[#FF8B00] text-white hover:bg-[#DE7A00]"
                          : "border border-[#0052CC] bg-white text-[#0052CC] hover:bg-[#DEEBFF]"
                      }`}
                    >
                      <UserCheck className="h-3.5 w-3.5" />
                      {conv.humanTakeover ? "Takeover ON (Resume AI)" : "Human Takeover"}
                    </button>

                    <Link
                      href={`/chat/${conv.id}`}
                      target="_blank"
                      className="inline-flex items-center gap-1 rounded border border-[#DFE1E6] bg-white px-2 py-1.5 text-[11px] font-medium text-[#0052CC] hover:bg-[#F4F5F7]"
                      title="Open WhatsApp customer view"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </Link>
                  </div>
                </div>

                {/* Messages */}
                <div className="flex-1 space-y-2.5 overflow-y-auto bg-[#FAFBFC] p-4" style={{ maxHeight: 460 }}>
                  {conv.messages.map((m) => {
                    const isCustomer = m.role === "customer";
                    const isOps = m.role === "human_ops";
                    return (
                      <div key={m.id} className={`flex ${isCustomer ? "justify-end" : "justify-start"}`}>
                        <div
                          className={`max-w-[82%] rounded-lg px-3 py-2 text-xs leading-relaxed shadow-sm ${
                            isCustomer
                              ? "bg-[#DEEBFF] text-[#172B4D]"
                              : isOps
                                ? "bg-[#FFF0B3] text-[#172B4D] border border-[#FFE380]"
                                : "bg-white text-[#172B4D] border border-[#DFE1E6]"
                          }`}
                        >
                          <p className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#5E6C84]">
                            {isCustomer ? "Customer" : isOps ? "Human Ops Agent" : "AI Agent"}
                          </p>
                          <p className="whitespace-pre-wrap">{m.text}</p>
                          <p className="mt-1 text-right text-[10px] text-[#7A869A]">
                            {new Date(m.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Manual Ops Composer */}
                <form onSubmit={handleSendOpsReply} className="border-t border-[#DFE1E6] bg-white p-3">
                  {!conv.humanTakeover ? (
                    <p className="text-[11px] text-[#5E6C84]">
                      Toggle <strong>Human Takeover</strong> ON to pause AI replies and send a manual message from Ops.
                    </p>
                  ) : (
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={opsReply}
                        onChange={(e) => setOpsReply(e.target.value)}
                        placeholder="Type manual reply as Ops Agent (AI paused)…"
                        className="flex-1 rounded border border-[#DFE1E6] px-3 py-2 text-xs focus:border-[#0052CC] focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={sendingReply || !opsReply.trim()}
                        className="inline-flex items-center gap-1.5 rounded bg-[#0052CC] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0747A6] disabled:opacity-50"
                      >
                        <Send className="h-3.5 w-3.5" />
                        Send
                      </button>
                    </div>
                  )}
                </form>
              </>
            )}
          </div>

          {/* Per-Shipment Timeline Side Panel */}
          <div className="overflow-hidden rounded-lg border border-[#DFE1E6] bg-white lg:col-span-3">
            <div className="border-b border-[#DFE1E6] px-4 py-2.5">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-[#5E6C84]">
                Shipment Timeline
              </h2>
            </div>
            <div className="max-h-[620px] overflow-y-auto p-4">
              {!detail ? (
                <p className="text-xs text-[#5E6C84]">Timeline events appear here.</p>
              ) : (
                <>
                  <div className="mb-4 rounded border border-[#DFE1E6] bg-[#FAFBFC] p-3 text-[11px]">
                    <p className="font-semibold text-[#172B4D]">Masked PII Audit View</p>
                    <p className="mt-1 text-[#5E6C84]">Name: {detail.shipment.customerNameMasked ?? "—"}</p>
                    <p className="text-[#5E6C84]">Phone: {detail.shipment.customerPhoneMasked ?? "—"}</p>
                    <p className="text-[#5E6C84]">Address: {detail.shipment.addressMasked ?? "—"}</p>
                  </div>

                  <ol className="space-y-3 border-l-2 border-[#EBECF0] pl-3">
                    {detail.timelineEvents.map((ev) => (
                      <li key={ev.id} className="relative">
                        <span className="absolute -left-[17px] top-1 h-2.5 w-2.5 rounded-full bg-[#0052CC]" />
                        <span className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${EVENT_BADGE[ev.type] ?? "bg-[#F4F5F7] text-[#42526E]"}`}>
                          {ev.type}
                        </span>
                        <p className="mt-1 text-xs text-[#172B4D]">{ev.summary}</p>
                        <p className="mt-0.5 text-[10px] text-[#7A869A]">
                          {new Date(ev.createdAt).toLocaleString()}
                        </p>
                      </li>
                    ))}
                  </ol>
                </>
              )}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
