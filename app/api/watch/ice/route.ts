import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// Servidores que ajudam os aparelhos a se acharem pra transmitir o arquivo (WebRTC).
// STUN de graça sempre; TURN (passa por redes de celular/4G mais fechadas) se estiver configurado:
//   WATCH_TURN_URLS="turn:a.example.com:3478,turns:a.example.com:5349"  WATCH_TURN_USER  WATCH_TURN_PASS
//   ou METERED_TURN_APP + METERED_TURN_KEY (plano gratis da metered.ca)
export async function GET() {
  const servers: any[] = [
    { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
    { urls: "stun:stun.cloudflare.com:3478" },
  ];
  const urls = (process.env.WATCH_TURN_URLS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (urls.length) servers.push({ urls, username: process.env.WATCH_TURN_USER || "", credential: process.env.WATCH_TURN_PASS || "" });
  const app = process.env.METERED_TURN_APP, chave = process.env.METERED_TURN_KEY;
  if (app && chave) {
    try {
      const r = await fetch(`https://${app}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(chave)}`, { cache: "no-store" });
      const lista = await r.json();
      if (Array.isArray(lista)) servers.push(...lista);
    } catch {}
  }
  return NextResponse.json({ iceServers: servers }, { headers: { "Cache-Control": "no-store" } });
}
