import "./watch.css";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "zoiudowatch — watch together",
  description: "Watch YouTube, Google Drive and video links together, perfectly in sync, on PC and phone.",
};

export default function WatchLayout({ children }: { children: React.ReactNode }) {
  return <div lang="en">{children}</div>;
}
