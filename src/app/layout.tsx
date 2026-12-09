import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { HeaderShell, SiteHeader } from "@/components/header/site-header";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Meridian AV Rentals", template: "%s · Meridian AV Rentals" },
  description: "Production gear for your next shoot, stream, or event.",
};

export const viewport: Viewport = { themeColor: "#101c32" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>
        <a
          href="#main"
          className="absolute left-3 top-2 z-10 -translate-y-[160%] bg-white p-2.5 focus:translate-y-0"
        >
          Skip to content
        </a>
        {/* The header reads the session, so it streams in behind its own boundary. */}
        <Suspense fallback={<HeaderShell />}>
          <SiteHeader />
        </Suspense>
        {children}
      </body>
    </html>
  );
}
