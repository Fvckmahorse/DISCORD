import { NextRequest, NextResponse } from "next/server";
import Ably from "ably";
import { salaValida } from "@/lib/watch";

export const dynamic = "force-dynamic";

// Entrega um token do Ably que só vale pro canal dessa sala (a chave fica só no servidor).
export async function GET(req: NextRequest, { params }: { params: { sala: string } }) {
  const sala = (params.sala || "").toLowerCase();
  const me = req.nextUrl.searchParams.get("me") || "";
  const chave = process.env.ABLY_API_KEY;
  if (!chave) return NextResponse.json({ erro: "realtime off" }, { status: 503 });
  if (!salaValida(sala) || !/^[A-Za-z0-9_-]{6,40}$/.test(me)) return NextResponse.json({ erro: "invalid" }, { status: 400 });
  const rest = new Ably.Rest({ key: chave });
  const pedido = await rest.auth.createTokenRequest({
    clientId: me,
    ttl: 4 * 60 * 60 * 1000,
    capability: { [`watch:${sala}`]: ["publish", "subscribe", "presence"] },
  });
  return NextResponse.json(pedido, { headers: { "Cache-Control": "no-store" } });
}
