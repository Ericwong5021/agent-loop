import "./globals.css";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "AgentLoop MVP",
  description: "Windows-only PRD tree orchestration dashboard",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
