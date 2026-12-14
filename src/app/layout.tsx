import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import "./globals.css";
import { DisclaimerBanner } from "@/components/DisclaimerBanner";
import { TickerSearch } from "@/components/TickerSearch";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Precursor — US Equity Volatility Screener",
  description: "Precursor-pattern detection for big-gainer setups across US-listed equities.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <body className="min-h-full flex flex-col" suppressHydrationWarning>
        <DisclaimerBanner />
        <header className="border-b border-neutral-800 px-4 py-3 flex items-center gap-6">
          <span className="font-semibold tracking-tight">PRECURSOR</span>
          <nav className="flex gap-4 text-sm text-neutral-400">
            <Link href="/" className="hover:text-neutral-100">
              Dashboard
            </Link>
            <Link href="/events" className="hover:text-neutral-100">
              Gainer Explorer
            </Link>
            <Link href="/scanner" className="hover:text-neutral-100">
              Forward Scanner
            </Link>
            <Link href="/premarket-study" className="hover:text-neutral-100">
              Pre-market Study
            </Link>
            <Link href="/catalyst-study" className="hover:text-neutral-100">
              Catalyst Study
            </Link>
            <Link href="/watchlist" className="hover:text-neutral-100">
              Watchlist
            </Link>
          </nav>
          <TickerSearch />
        </header>
        <main className="flex-1">{children}</main>
      </body>
    </html>
  );
}
