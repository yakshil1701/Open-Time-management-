import type { Metadata, Viewport } from "next";
import { Kiosk } from "./kiosk.tsx";

export const metadata: Metadata = {
  title: "Time clock",
  appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "Time clock" },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, maximumScale: 1, userScalable: false, themeColor: "#14263f" };

export default function KioskPage() {
  return <Kiosk />;
}
