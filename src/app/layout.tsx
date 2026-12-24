import type { Metadata } from "next";
import "./globals.css";
import { TopNav } from "@/components/TopNav";

export const metadata: Metadata = {
  title: "Smart Registration Advisor | المرشد الذكي للتسجيل",
  description:
    "Deterministic rule-checked university registration advisor for study plan verification, eligibility checks, and bilingual schedule suggestions.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>
        <TopNav />
        <main>{children}</main>
      </body>
    </html>
  );
}
