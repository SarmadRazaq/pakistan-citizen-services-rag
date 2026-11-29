import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Noto_Nastaliq_Urdu } from "next/font/google";

import { ToastProvider } from "@/components/Toast";

import "./globals.css";

// Geist carries all Latin UI text, Geist Mono the code and numbers; Urdu is set in Nastaliq below.
const geist = Geist({ subsets: ["latin"], display: "swap", variable: "--font-geist" });
const geistMono = Geist_Mono({ subsets: ["latin"], display: "swap", variable: "--font-geist-mono" });

// Nastaliq for every element marked lang="ur" (see globals.css). Only the Arabic subset is
// loaded, and no metric fallback is generated, so Latin text keeps the UI font.
const nastaliq = Noto_Nastaliq_Urdu({
  subsets: ["arabic"],
  weight: ["400", "700"],
  display: "swap",
  variable: "--font-nastaliq",
  adjustFontFallback: false,
  preload: false,
});

export const metadata: Metadata = {
  title: "Citizen Services Helpdesk",
  description: "Cited answers about Pakistani citizen services and rights, in English, Urdu and Roman Urdu.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fafafa" },
    { media: "(prefers-color-scheme: dark)", color: "#09090b" },
  ],
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${geist.variable} ${geistMono.variable} ${nastaliq.variable}`}>
      <body className="min-h-screen antialiased">
        <ToastProvider>{children}</ToastProvider>
      </body>
    </html>
  );
}
