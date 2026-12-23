import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Pulse: SaaS revenue metrics from Stripe webhooks",
  description:
    "Stripe billing events flow into Postgres; a dashboard shows MRR, churn and cohorts; an agent answers questions with the SQL it ran.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        {children}
        <footer className="mt-auto border-t border-line py-4 text-center text-xs text-faint">
          Quillstack is a fictional company. Every customer, event and number in Pulse is synthetic demo data.
        </footer>
      </body>
    </html>
  );
}
