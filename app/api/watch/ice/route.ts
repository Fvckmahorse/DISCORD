import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// Servidores que ajudam os aparelhos a se acharem pra transmitir o arquivo (WebRTC).
// STUN de graça sempre; TURN (passa por redes de celular/4G mais fechadas) se estiver configurado:
//   WATCH_TURN_URLS="turn:a.example.com:3478,turns:a.example.com:5349"  WATCH_TURN_USER  WATCH_TURN_PASS
//   ou METERED_TURN_APP + METERED_TURN_KEY (plano gratis da metered.ca)
export async function GET() {
  const temTurn = !!(process.env.CF_TURN_KEY_ID || process.env.WATCH_TURN_URLS || process.env.METERED_TURN_APP);
  const servers: any[] = [
    { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
    { urls: "stun:stun.cloudflare.com:3478" },
  ];
  const urls = (process.env.WATCH_TURN_URLS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (urls.length) servers.push({ urls, username: process.env.WATCH_TURN_USER || "", credential: process.env.WATCH_TURN_PASS || "" });
  // Cloudflare Realtime TURN (1000 GB/mes gratis): CF_TURN_KEY_ID + CF_TURN_KEY_TOKEN
  const cfId = process.env.CF_TURN_KEY_ID, cfToken = process.env.CF_TURN_KEY_TOKEN;
  if (cfId && cfToken) {
    try {
      const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${cfId}/credentials/generate-ice-servers`, {
        method: "POST",
        headers: { Authorization: `Bearer ${cfToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ttl: 86400 }),
        cache: "no-store",
      });
      const d = await r.json();
      if (Array.isArray(d?.iceServers)) {
        // tira as portas 53 (alguns navegadores travam tentando elas)
        for (const sv of d.iceServers) {
          const u = (Array.isArray(sv.urls) ? sv.urls : [sv.urls]).filter((x: string) => !/:53(\?|$)/.test(x));
          if (u.length) servers.push({ ...sv, urls: u });
        }
      }
    } catch {}
  }
  // aceita o nome do app de qualquer jeito: "meuapp", "meuapp.metered.live", "https://meuapp.metered.live/..."
  const app = (process.env.METERED_TURN_APP || "").trim().replace(/^https?:\/\//, "").split("/")[0].replace(/\.metered\.live$/, "");
  const chave = (process.env.METERED_TURN_KEY || "").trim();
  let metered = "";
  if (app && chave) {
    try {
      const r = await fetch(`https://${app}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(chave)}`, { cache: "no-store" });
      const lista = await r.json().catch(() => null);
      if (Array.isArray(lista) && lista.length) { servers.push(...lista); metered = "ok"; }
      else metered = `http ${r.status}`;
    } catch (e: any) { metered = "unreachable"; }
  } else if (app || chave) metered = app ? "missing key" : "missing app";
  return NextResponse.json({ iceServers: servers, turn: temTurn, ...(metered ? { metered } : {}) }, { headers: { "Cache-Control": "no-store" } });
}
