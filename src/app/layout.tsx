import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "ClearCOD — Courier COD Settlement Reconciliation for Bangladesh Ecommerce",
  description:
    "Know what your courier owes you. ClearCOD helps Bangladesh ecommerce merchants, apparel sellers, operations managers, and finance teams reconcile cash-on-delivery settlements.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col bg-white text-[#0B1B34] selection:bg-blue-100 selection:text-[#0B1B34]">
        {children}
      </body>
    </html>
  );
}
