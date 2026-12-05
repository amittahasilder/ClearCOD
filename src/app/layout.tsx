import type { Metadata } from "next";
import type { ReactNode } from "react";
import {
  Geist,
  Geist_Mono,
  Noto_Sans_Bengali,
  Noto_Sans_SC,
} from "next/font/google";

import { AppProviders } from "@/components/providers/app-providers";
import { CommandPalette } from "@/components/ui/command-palette";
import { APP_BRAND } from "@/lib/config/brand";
import { buildPreHydrationInitScript } from "@/lib/theme/config";

import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  display: "swap",
});

const notoSansBengali = Noto_Sans_Bengali({
  variable: "--font-noto-bengali",
  subsets: ["bengali", "latin"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
});

const notoSansSc = Noto_Sans_SC({
  variable: "--font-noto-sc",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
  preload: false,
});

export const metadata: Metadata = {
  title: `${APP_BRAND.name} — ${APP_BRAND.tagline}`,
  description:
    "Know what your courier owes you. Multi-tenant COD settlement reconciliation platform for ecommerce merchants, operations managers, and finance teams.",
  ...(APP_BRAND.faviconUrl
    ? { icons: { icon: APP_BRAND.faviconUrl } }
    : {}),
};

const PRE_HYDRATION_SCRIPT = buildPreHydrationInitScript(
  APP_BRAND.defaultTheme,
  APP_BRAND.defaultLocale,
);

export default function RootLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    <html
      lang={APP_BRAND.defaultLocale}
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} ${notoSansBengali.variable} ${notoSansSc.variable} h-full antialiased`}
    >
      <head>
        <script
          dangerouslySetInnerHTML={{ __html: PRE_HYDRATION_SCRIPT }}
        />
      </head>
      <body className="min-h-full flex flex-col bg-white text-[#0B1B34] selection:bg-blue-100 selection:text-[#0B1B34] dark:bg-[#071122] dark:text-slate-100 dark:selection:bg-blue-500/30 dark:selection:text-white">
        <AppProviders>
          {children}
          <CommandPalette />
        </AppProviders>
      </body>
    </html>
  );
}
