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
  icons: { icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%23000000'/%3E%3Crect x='6' y='10' width='20' height='15' rx='5' fill='none' stroke='%23d1e6af' stroke-width='2'/%3E%3Cpath d='M16 6v4M11 16h.01M21 16h.01M12 21h8' stroke='%23d1e6af' stroke-width='2' stroke-linecap='round'/%3E%3C/svg%3E" },
};

export const viewport: Viewport = { themeColor: "#000000", colorScheme: "dark", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en" style={{ colorScheme: "dark" }}><body className={`antialiased ${bodyFont.variable} ${displayFont.variable} ${monoFont.variable}`}>{children}</body></html>;
}
