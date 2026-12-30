import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import localFont from "next/font/local";
import "./globals.css";
import "./workbench-studio.css";

const bodyFont = localFont({ src: "./fonts/dmsans.woff2", variable: "--font-body", display: "swap" });
const displayFont = localFont({ src: "./fonts/manrope.woff2", variable: "--font-display", display: "swap" });
const monoFont = localFont({ src: "./fonts/jetbrainsmono.woff2", variable: "--font-mono", display: "swap" });

export const metadata: Metadata = {
  title: "Botcrew — Your AI workspace",
  description: "Your agents, automations, and ideas in motion — running around the clock. The workspace built for getting things done.",
  manifest: "/manifest.webmanifest",
  icons: { icon: "/icon.svg", apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }] },
};

export const viewport: Viewport = { themeColor: "#000000", colorScheme: "dark", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en" style={{ colorScheme: "dark" }}><body className={`antialiased ${bodyFont.variable} ${displayFont.variable} ${monoFont.variable}`}>{children}</body></html>;
}
