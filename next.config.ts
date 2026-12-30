import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  // Without this, a stray lockfile above the repo makes Next treat C:\Users\<name> as the project
  // root: .env.local in this directory is then never loaded, and the server silently runs on
  // whatever the shell happened to export. Pin the root to this app.
  turbopack: { root: path.resolve(__dirname) },
  // The badge sits on top of the index footer where it reads as a broken control.
  devIndicators: { position: "bottom-right" },
  // Spec 38 — browser-facing defence in depth: no sniffing, no framing, a strict referrer and a
  // minimal permissions policy. The API already refuses cross-origin writes at the handler.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // The composer reflects this policy; setting up transcription does not enable capture.
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=()" },
        ],
      },
      // Header rules are applied in order; the global policy above otherwise overrides
      // a private reference route's response header on the actual wire.
      { source: "/api/skills/history", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
      { source: "/api/skills/references", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
    ];
  },
};

export default nextConfig;
