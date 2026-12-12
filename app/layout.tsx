import type { Metadata } from "next";
import { Manrope } from "next/font/google";
import "./globals.css";
import AppShell from "@/components/AppShell";
import { currentUser } from "@/lib/auth/session";

const ui = Manrope({
  variable: "--font-ui",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Verdora OS · Sustain Agro",
  description: "Live sensor monitoring and actuator control for the Greenhouse",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const user = await currentUser();
  return (
    <html lang="en" className={`${ui.variable} h-full antialiased`} suppressHydrationWarning>
      <head>
        {/* Apply the saved theme before first paint so the page doesn't flash. */}
        <script dangerouslySetInnerHTML={{ __html: `try{if(localStorage.getItem("theme")==="light")document.documentElement.dataset.theme="light"}catch(e){}` }} />
      </head>
      <body className="min-h-full flex flex-col"><AppShell user={user && { name: user.name, email: user.email, role: user.role }}>{children}</AppShell></body>
    </html>
  );
}
