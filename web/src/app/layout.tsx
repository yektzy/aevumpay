import type { Metadata } from "next";
import { Inter, Inter_Tight, JetBrains_Mono } from "next/font/google";
import type { ReactNode } from "react";
import { Header } from "@/components/Header";
import { Providers } from "./providers";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const interTight = Inter_Tight({ subsets: ["latin"], weight: ["500", "600", "700"], variable: "--font-inter-tight", display: "swap" });
const jetbrains = JetBrains_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-jetbrains", display: "swap" });

export const metadata: Metadata = {
  title: { default: "AevumPay — Invoice payments in tUSD8 on Aevum", template: "%s · AevumPay" },
  description: "Create invoices and get paid in tUSD8 on QDay Aevum testnet — standard or gasless, with every receipt verified on-chain.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${interTight.variable} ${jetbrains.variable}`}>
      <body>
        <Providers>
          <Header />
          {children}
          <footer className="shell" style={{ paddingBottom: 32 }}>
            <p className="fine">AevumPay — invoice payments in tUSD8 on QDay Aevum testnet. Based on Aevum Starter Kit (MIT, PQA Labs).</p>
          </footer>
        </Providers>
      </body>
    </html>
  );
}
