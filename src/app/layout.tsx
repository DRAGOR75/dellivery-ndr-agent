import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Dellivery NDR Recovery — Ops Console",
  description: "Multilingual AI agent for COD NDR recovery, idempotent TMS write-backs, and live operations control.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
