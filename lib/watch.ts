// zoiudowatch — estado das salas no Upstash Redis (o mesmo KV do zoiudo).
// Cada sala: estado do player (fonte, tocando, posição, quando mudou), chat e quem está online.
// Tudo expira sozinho 24h depois da última atividade.

import type { FonteVideo } from "@/lib/watchSources";

const URL_KV = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN_KV = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const TTL = 60 * 60 * 24;

export type EstadoSala = {
  fonte: (FonteVideo & { titulo?: string }) | null;
  tocando: boolean;
  pos: number;        // segundos no momento "em"
  em: number;         // Date.now() do servidor quando mudou
  ver: number;        // sobe a cada mudança
  por: string;        // id de quem mudou
  porNome: string;
};

export type Mensagem = { s: number; id: string; nick: string; txt: string; t: number; sis?: boolean };
export type Membro = { id: string; nick: string; t: number };

export function kvPronto() { return !!(URL_KV && TOKEN_KV); }

async function pipeline(cmds: (string | number)[][]): Promise<any[]> {
  if (!kvPronto()) throw new Error("Database (KV) not configured.");
  const res = await fetch(`${URL_KV}/pipeline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN_KV}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmds),
    cache: "no-store",
  });
  const d = await res.json();
  if (!Array.isArray(d)) throw new Error(d?.error || "Database error");
  return d.map((r: any) => {
    if (r?.error) throw new Error(r.error);
    return r?.result;
  });
}

export const salaValida = (s: string) => /^[a-z0-9]{4,12}$/.test(s);
const k = (sala: string, p: string) => `w:${sala}:${p}`;

export function limpar(txt: unknown, max: number): string {
  return String(txt ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
}

/** Leitura que cada pessoa faz a cada ~1s. */
export async function lerSala(sala: string, me: string, nick: string, ping: boolean, desde: number) {
  const cmds: (string | number)[][] = [["GET", k(sala, "st")], ["GET", k(sala, "seq")]];
  if (ping) {
    cmds.push(["HSET", k(sala, "m"), me, JSON.stringify({ nick, t: Date.now() })]);
    cmds.push(["EXPIRE", k(sala, "m"), TTL]);
    cmds.push(["HGETALL", k(sala, "m")]);
  }
  const r = await pipeline(cmds);
  const st: EstadoSala | null = r[0] ? JSON.parse(r[0]) : null;
  const seq = Number(r[1] || 0);
  let membros: Membro[] | undefined;
  if (ping) {
    const lista: string[] = r[4] || [];
    const agora = Date.now();
    membros = [];
    const velhos: string[] = [];
    for (let i = 0; i < lista.length; i += 2) {
      try {
        const v = JSON.parse(lista[i + 1]);
        if (agora - v.t < 20000) membros.push({ id: lista[i], nick: v.nick, t: v.t });
        else velhos.push(lista[i]);
      } catch { velhos.push(lista[i]); }
    }
    if (velhos.length) pipeline([["HDEL", k(sala, "m"), ...velhos]]).catch(() => {});
  }
  let msgs: Mensagem[] | undefined;
  if (seq > desde) {
    const [lst] = await pipeline([["LRANGE", k(sala, "chat"), -60, -1]]);
    msgs = (lst || []).map((x: string) => JSON.parse(x)).filter((m: Mensagem) => m.s > desde);
  }
  return { st, seq, membros, msgs };
}

export async function salvarEstado(
  sala: string,
  me: string,
  nick: string,
  mudanca: { fonte?: EstadoSala["fonte"]; tocando: boolean; pos: number; em?: number },
): Promise<EstadoSala> {
  const [atual] = await pipeline([["GET", k(sala, "st")]]);
  const velho: EstadoSala | null = atual ? JSON.parse(atual) : null;
  // "em" (e "ver") = momento da acao no relogio do servidor. O aparelho manda o dele (ja acertado
  // com o servidor) pra ordem ficar igual a do tempo real; se vier muito fora, usa a hora daqui.
  const agora = Date.now();
  let em = Number(mudanca.em);
  if (!Number.isFinite(em) || Math.abs(em - agora) > 15000) em = agora;
  em = Math.max(em, (velho?.ver || 0) + 1);
  const novo: EstadoSala = {
    fonte: mudanca.fonte !== undefined ? mudanca.fonte : velho?.fonte ?? null,
    tocando: !!mudanca.tocando,
    pos: Math.max(0, Number(mudanca.pos) || 0),
    em,
    ver: em,
    por: me,
    porNome: nick,
  };
  await pipeline([["SET", k(sala, "st"), JSON.stringify(novo), "EX", TTL]]);
  return novo;
}

export async function enviarMensagem(sala: string, me: string, nick: string, txt: string, sis = false) {
  const [s] = await pipeline([["INCR", k(sala, "seq")], ["EXPIRE", k(sala, "seq"), TTL]]);
  const m: Mensagem = { s: Number(s), id: me, nick, txt, t: Date.now(), ...(sis ? { sis: true } : {}) };
  await pipeline([
    ["RPUSH", k(sala, "chat"), JSON.stringify(m)],
    ["LTRIM", k(sala, "chat"), -100, -1],
    ["EXPIRE", k(sala, "chat"), TTL],
  ]);
  return m;
}

export async function sairDaSala(sala: string, me: string) {
  await pipeline([["HDEL", k(sala, "m"), me]]);
}
