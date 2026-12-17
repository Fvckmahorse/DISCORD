import { NextRequest, NextResponse } from "next/server";
import { kvPronto, salaValida, limpar, lerSala, salvarEstado, enviarMensagem, sairDaSala } from "@/lib/watch";
import { lerLink } from "@/lib/watchSources";

export const dynamic = "force-dynamic";

const semCache = { "Cache-Control": "no-store" };
const erro = (msg: string, status = 400) => NextResponse.json({ erro: msg }, { status, headers: semCache });
const idValido = (s: string) => /^[A-Za-z0-9_-]{6,40}$/.test(s);

// GET: leitura periódica (estado + chat novo + quem está online)
export async function GET(req: NextRequest, { params }: { params: { sala: string } }) {
  const sala = (params.sala || "").toLowerCase();
  if (!salaValida(sala)) return erro("Invalid room");
  if (!kvPronto()) return erro("Database not configured", 500);
  const q = req.nextUrl.searchParams;
  const me = q.get("me") || "";
  if (!idValido(me)) return erro("Invalid id");
  const nick = limpar(q.get("nick"), 24) || "Guest";
  const desde = Math.max(0, Number(q.get("desde")) || 0);
  const ping = q.get("ping") === "1";
  try {
    const r = await lerSala(sala, me, nick, ping, desde);
    return NextResponse.json({ agora: Date.now(), ...r }, { headers: semCache });
  } catch (e: any) {
    return erro(e?.message || "error", 500);
  }
}

// POST: mudar o player, mandar mensagem ou sair
export async function POST(req: NextRequest, { params }: { params: { sala: string } }) {
  const sala = (params.sala || "").toLowerCase();
  if (!salaValida(sala)) return erro("Invalid room");
  if (!kvPronto()) return erro("Database not configured", 500);
  let b: any;
  try { b = await req.json(); } catch { return erro("Invalid JSON"); }
  const me = String(b?.me || "");
  if (!idValido(me)) return erro("Invalid id");
  const nick = limpar(b?.nick, 24) || "Guest";
  try {
    if (b.op === "estado") {
      const st = await salvarEstado(sala, me, nick, { tocando: !!b.tocando, pos: Number(b.pos) || 0, em: Number(b.em) });
      return NextResponse.json({ agora: Date.now(), st }, { headers: semCache });
    }
    if (b.op === "fonte") {
      const fonte = lerLink(limpar(b.link, 600));
      if (!fonte) return erro("Link not recognized. Use YouTube, Google Drive or a direct video link (.mp4, .webm, .m3u8).");
      const titulo = limpar(b.titulo, 120) || undefined;
      const st = await salvarEstado(sala, me, nick, { fonte: { ...fonte, titulo }, tocando: false, pos: 0 });
      const m = await enviarMensagem(sala, me, nick, `${nick} put on a new video`, true);
      return NextResponse.json({ agora: Date.now(), st, m }, { headers: semCache });
    }
    if (b.op === "fonteLocal") {
      const nome = limpar(b.nome, 120) || "video";
      const dur = Number(b.dur);
      const fonte = {
        tipo: "local" as const, nome, host: me, hostNome: nick,
        dur: Number.isFinite(dur) && dur > 0 ? Math.round(dur * 10) / 10 : undefined,
        url: `local:${me}:${Date.now()}`,
      };
      const st = await salvarEstado(sala, me, nick, { fonte, tocando: false, pos: 0 });
      const m = await enviarMensagem(sala, me, nick, `${nick} is sharing a file from their computer`, true);
      return NextResponse.json({ agora: Date.now(), st, m }, { headers: semCache });
    }
    if (b.op === "chat") {
      const txt = limpar(b.txt, 300);
      if (!txt) return erro("Empty message");
      const m = await enviarMensagem(sala, me, nick, txt);
      return NextResponse.json({ ok: true, m }, { headers: semCache });
    }
    if (b.op === "entrou") {
      const m = await enviarMensagem(sala, me, nick, `${nick} joined the room`, true);
      return NextResponse.json({ ok: true, m }, { headers: semCache });
    }
    if (b.op === "sair") {
      await sairDaSala(sala, me);
      return NextResponse.json({ ok: true }, { headers: semCache });
    }
    return erro("Unknown operation");
  } catch (e: any) {
    return erro(e?.message || "error", 500);
  }
}
