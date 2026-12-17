"use client";
// zoiudowatch — the room: synced player + chat + who's online.
// Sync: the server keeps {playing, position, when it changed}. Each client polls every ~1s,
// estimates where the video should be right now and corrects play/pause/seek drift.

import { useCallback, useEffect, useRef, useState } from "react";
import { lerLink, nomeFonte } from "@/lib/watchSources";
import type { EstadoSala, Mensagem, Membro } from "@/lib/watch";
import { criarPlayer, type Player, type EventoUsuario } from "../players";

function idAleatorio() {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
}
function lerLocal(k: string) { try { return localStorage.getItem(k) || ""; } catch { return ""; } }
function gravarLocal(k: string, v: string) { try { localStorage.setItem(k, v); } catch {} }
const fmt = (s: number) => {
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return (h ? `${h}:${String(m).padStart(2, "0")}` : String(m)) + ":" + String(x).padStart(2, "0");
};
// junta mensagens sem repetir (a mesma pode chegar pelo envio e pela leitura ao mesmo tempo)
function juntar(atual: Mensagem[], novas: Mensagem[]) {
  const vistos = new Set(atual.map((m) => m.s));
  const add = novas.filter((m) => !vistos.has(m.s) && (vistos.add(m.s), true));
  if (!add.length) return atual;
  return [...atual, ...add].sort((a, b) => a.s - b.s).slice(-150);
}
const chaveFonte = (st: EstadoSala | null) => (st?.fonte ? `${st.fonte.tipo}:${"id" in st.fonte ? st.fonte.id : st.fonte.url}` : "");

export default function WatchRoom({ sala }: { sala: string }) {
  const [me, setMe] = useState("");
  const [nick, setNick] = useState("");
  const [nickTmp, setNickTmp] = useState("");
  const [entrou, setEntrou] = useState(false);
  const [st, setSt] = useState<EstadoSala | null>(null);
  const [msgs, setMsgs] = useState<Mensagem[]>([]);
  const [membros, setMembros] = useState<Membro[]>([]);
  const [link, setLink] = useState("");
  const [txt, setTxt] = useState("");
  const [aviso, setAviso] = useState("");
  const [erroLink, setErroLink] = useState("");
  const [copiado, setCopiado] = useState(false);
  const [online, setOnline] = useState(true);
  const [aba, setAba] = useState<"chat" | "people">("chat");
  const [drift, setDrift] = useState(0);

  const caixa = useRef<HTMLDivElement>(null);
  const chatFim = useRef<HTMLDivElement>(null);
  const player = useRef<Player | null>(null);
  const fonteCarregada = useRef("");
  const stRef = useRef<EstadoSala | null>(null);
  const verAplicada = useRef(0);
  const offset = useRef(0);       // server clock - local clock (ms)
  const melhorRtt = useRef(1e9);
  const seq = useRef(0);
  const suprimirAte = useRef(0);
  const ultimaAcao = useRef(0);
  const meRef = useRef(""), nickRef = useRef("");
  const emitTimer = useRef<any>(null);
  const contador = useRef(0);
  const ultimoSeek = useRef(0);

  useEffect(() => {
    // um id por aba (duas abas no mesmo navegador contam como duas pessoas)
    let id = "";
    try { id = sessionStorage.getItem("zw_id") || ""; } catch {}
    if (!/^[a-z0-9]{12}$/.test(id)) { id = idAleatorio(); try { sessionStorage.setItem("zw_id", id); } catch {} }
    setMe(id); meRef.current = id;
    const n = lerLocal("zw_nick");
    setNick(n); setNickTmp(n); nickRef.current = n;
  }, []);

  const suprimir = (ms = 1000) => { suprimirAte.current = Date.now() + ms; };
  const suprimido = () => Date.now() < suprimirAte.current;
  const agoraServidor = () => Date.now() + offset.current;
  const esperado = (s: EstadoSala) => s.pos + (s.tocando ? Math.max(0, agoraServidor() - s.em) / 1000 : 0);

  const api = useCallback(async (corpo: any) => {
    const r = await fetch(`/api/watch/${sala}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ me: meRef.current, nick: nickRef.current, ...corpo }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d?.erro || "Error");
    return d;
  }, [sala]);

  // bring the local player in line with the room state
  const aplicar = useCallback((s: EstadoSala | null, forcar: boolean) => {
    const p = player.current;
    if (!s || !p || !p.pronto || !p.sincronizavel) return;
    if (Date.now() - ultimaAcao.current < 1200 && !forcar) return; // the person is using the controls right now
    const alvo = esperado(s);
    const d = p.tempo() - alvo;
    setDrift(d);
    // depois de pular, espera o player assentar antes de corrigir de novo (evita ficar pulando sem parar)
    const podePular = Date.now() - ultimoSeek.current > (forcar ? 1500 : 4000);
    const pular = (t: number) => { if (!podePular) return; ultimoSeek.current = Date.now(); suprimir(2000); p.seek(t); };
    if (s.tocando) {
      const limite = p.carregando() ? 4 : forcar ? 0.5 : 1.2;
      if (Math.abs(d) > limite) { pular(alvo); p.taxa(1); }
      else if (Math.abs(d) > 0.15) p.taxa(1 - Math.max(-0.08, Math.min(0.08, d * 0.25)));
      else p.taxa(1);
      if (!p.tocando()) { suprimir(); p.play(); }
    } else {
      p.taxa(1);
      if (p.tocando()) { suprimir(); p.pause(); }
      if (Math.abs(d) > 0.4) pular(alvo);
    }
  }, []);

  // the person used the player controls: tell the room
  const aoUsuario = useCallback((_e: EventoUsuario) => {
    ultimaAcao.current = Date.now();
    clearTimeout(emitTimer.current);
    emitTimer.current = setTimeout(async () => {
      const p = player.current;
      if (!p) return;
      const tocando = p.tocando(), pos = p.tempo();
      const atual = stRef.current;
      if (atual) {
        const otimista = { ...atual, tocando, pos, em: agoraServidor(), por: meRef.current };
        stRef.current = otimista; setSt(otimista);
      }
      try {
        const d = await api({ op: "estado", tocando, pos });
        stRef.current = d.st; verAplicada.current = d.st.ver; setSt(d.st);
      } catch {}
    }, 180);
  }, [api]);

  // (re)create the player whenever the video changes
  const montarPlayer = useCallback((s: EstadoSala | null) => {
    const chave = chaveFonte(s);
    if (chave === fonteCarregada.current) return;
    fonteCarregada.current = chave;
    player.current?.destruir(); player.current = null;
    setAviso("");
    if (!s?.fonte || !caixa.current) return;
    suprimir(2500);
    player.current = criarPlayer({
      container: caixa.current,
      fonte: s.fonte,
      suprimido,
      aoUsuario,
      aoAviso: setAviso,
      aoPronto: () => { suprimir(1500); aplicar(stRef.current, true); },
    });
  }, [aoUsuario, aplicar]);

  // polling loop
  useEffect(() => {
    if (!entrou || !me) return;
    let vivo = true;
    let timer: any;
    const passo = async () => {
      contador.current++;
      const ping = contador.current % 5 === 1;
      const t0 = Date.now();
      try {
        const q = new URLSearchParams({ me: meRef.current, nick: nickRef.current, desde: String(seq.current), ping: ping ? "1" : "0" });
        const r = await fetch(`/api/watch/${sala}?${q}`, { cache: "no-store" });
        const d = await r.json();
        const t1 = Date.now();
        if (!r.ok) throw new Error(d?.erro);
        setOnline(true);
        const rtt = t1 - t0;
        if (rtt <= melhorRtt.current * 1.5) {
          melhorRtt.current = Math.min(melhorRtt.current, rtt);
          const novo = d.agora - (t0 + t1) / 2;
          offset.current = offset.current === 0 ? novo : offset.current * 0.7 + novo * 0.3;
        }
        if (d.msgs?.length) setMsgs((m) => juntar(m, d.msgs));
        seq.current = Math.max(seq.current, d.seq || 0);
        if (d.membros) setMembros(d.membros);
        const s: EstadoSala | null = d.st;
        if (s && s.ver !== verAplicada.current) {
          const mudouFonte = chaveFonte(s) !== fonteCarregada.current;
          stRef.current = s; setSt(s);
          if (mudouFonte) montarPlayer(s);
          if (s.por !== meRef.current || mudouFonte) aplicar(s, true);
          verAplicada.current = s.ver;
        } else if (s) {
          aplicar(s, false);
        }
      } catch {
        setOnline(false);
      }
      if (!vivo) return;
      const oculto = typeof document !== "undefined" && document.hidden;
      const intervalo = oculto ? 3000 : stRef.current?.tocando ? 1000 : 1500;
      timer = setTimeout(passo, intervalo);
    };
    passo();
    const sair = () => navigator.sendBeacon?.(`/api/watch/${sala}`, JSON.stringify({ op: "sair", me: meRef.current, nick: nickRef.current }));
    window.addEventListener("pagehide", sair);
    return () => { vivo = false; clearTimeout(timer); window.removeEventListener("pagehide", sair); };
  }, [entrou, me, sala, aplicar, montarPlayer]);

  useEffect(() => () => { player.current?.destruir(); }, []);
  useEffect(() => { chatFim.current?.scrollIntoView({ block: "end" }); }, [msgs, aba]);

  const entrar = async () => {
    const n = nickTmp.trim().slice(0, 24);
    if (!n) return;
    setNick(n); nickRef.current = n; gravarLocal("zw_nick", n);
    setEntrou(true);
    try { await api({ op: "entrou" }); } catch {}
  };

  const trocarVideo = async (e: React.FormEvent) => {
    e.preventDefault();
    setErroLink("");
    if (!lerLink(link)) { setErroLink("Link not recognized. Use YouTube, Google Drive or a direct video link (.mp4, .webm, .m3u8)."); return; }
    try {
      const d = await api({ op: "fonte", link });
      setLink("");
      stRef.current = d.st; verAplicada.current = d.st.ver; setSt(d.st);
      montarPlayer(d.st);
    } catch (err: any) { setErroLink(err.message); }
  };

  const mandar = async (e: React.FormEvent) => {
    e.preventDefault();
    const t = txt.trim();
    if (!t) return;
    setTxt("");
    try {
      const d = await api({ op: "chat", txt: t });
      if (d.m) setMsgs((m) => juntar(m, [d.m]));
    } catch {}
  };

  const compartilhar = async () => {
    const url = `${location.origin}/watch/${sala}`;
    if (navigator.share && /Mobi|Android|iPhone/i.test(navigator.userAgent)) {
      try { await navigator.share({ title: "zoiudowatch", text: "Watch with me 🍿", url }); return; } catch {}
    }
    try { await navigator.clipboard.writeText(url); setCopiado(true); setTimeout(() => setCopiado(false), 1800); } catch {}
  };

  const syncTxt = !st?.fonte ? "" : !online ? "reconnecting…" : !player.current?.sincronizavel ? "not synced" : Math.abs(drift) < 0.6 ? "in sync" : `syncing (${drift > 0 ? "+" : ""}${drift.toFixed(1)}s)`;

  return (
    <main className="zw">
      <header className="zw-top">
        <a href="/watch" className="mark" style={{ marginBottom: 0 }}>
          <div className="glyph"><img src="/logo.png" alt="" /></div>
          <div className="wordmark">zoiudo<span>watch</span></div>
        </a>
        <div className="row">
          <span className="pill">room {sala}</span>
          <span className="zw-online"><span className="dot" /> {membros.length || 1} watching</span>
          <button className="btn btn-primary" onClick={compartilhar}>{copiado ? "Link copied ✓" : "Invite"}</button>
        </div>
      </header>

      <div className="zw-grid">
        <section className="zw-main">
          <div className="zw-player">
            <div ref={caixa} className="zw-caixa" />
            {!st?.fonte && (
              <div className="zw-vazio">
                <div className="zw-vazio-icone">🍿</div>
                <div>Paste a link below to start watching together</div>
                <div className="faint" style={{ fontSize: 13 }}>YouTube · Google Drive · direct video links</div>
              </div>
            )}
          </div>

          <div className="zw-status">
            <span>{st?.fonte ? <>Playing from <b>{nomeFonte(st.fonte)}</b>{st.porNome ? <> · last action by {st.porNome}</> : null}</> : "Nothing playing yet"}</span>
            {syncTxt && <span className={`zw-sync ${syncTxt === "in sync" ? "ok" : ""}`}>{syncTxt}</span>}
          </div>
          {aviso && <div className="note zw-aviso">⚠️ {aviso}</div>}

          <form className="zw-link" onSubmit={trocarVideo}>
            <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="Paste a YouTube, Google Drive or video link…" inputMode="url" />
            <button className="btn btn-primary" type="submit">Watch</button>
          </form>
          {erroLink && <div className="zw-erro">{erroLink}</div>}
          {st?.fonte?.tipo === "drive" && !process.env.NEXT_PUBLIC_GDRIVE_API_KEY && (
            <div className="faint" style={{ fontSize: 12, marginTop: 6 }}>Drive tip: the file must be shared as “Anyone with the link”.</div>
          )}
        </section>

        <aside className="zw-side">
          <div className="zw-abas">
            <button className={aba === "chat" ? "on" : ""} onClick={() => setAba("chat")}>Chat</button>
            <button className={aba === "people" ? "on" : ""} onClick={() => setAba("people")}>People ({membros.length || 1})</button>
          </div>
          {aba === "chat" ? (
            <>
              <div className="zw-chat">
                {msgs.length === 0 && <div className="faint zw-chat-vazio">No messages yet. Say hi 👋</div>}
                {msgs.map((m) => m.sis ? (
                  <div key={m.s} className="zw-msg sis">{m.txt}</div>
                ) : (
                  <div key={m.s} className={`zw-msg ${m.id === me ? "eu" : ""}`}>
                    <span className="zw-nick">{m.nick}</span>
                    <span className="zw-txt">{m.txt}</span>
                    <span className="zw-hora">{new Date(m.t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                  </div>
                ))}
                <div ref={chatFim} />
              </div>
              <form className="zw-enviar" onSubmit={mandar}>
                <input value={txt} onChange={(e) => setTxt(e.target.value)} placeholder="Message…" maxLength={300} />
                <button className="btn btn-primary" type="submit">Send</button>
              </form>
            </>
          ) : (
            <div className="zw-pessoas">
              {(membros.length ? membros : [{ id: me, nick, t: 0 }]).map((m) => (
                <div key={m.id} className="zw-pessoa">
                  <span className="zw-avatar">{(m.nick || "?").slice(0, 1).toUpperCase()}</span>
                  <span>{m.nick}{m.id === me ? " (you)" : ""}</span>
                </div>
              ))}
              {st?.fonte && st.tocando !== undefined && (
                <div className="faint" style={{ fontSize: 12, marginTop: 10 }}>
                  {st.tocando ? "▶ Playing" : "❚❚ Paused"} at {fmt(esperado(st))}
                </div>
              )}
            </div>
          )}
        </aside>
      </div>

      {!entrou && (
        <div className="zw-modal">
          <form className="card zw-entrar" onSubmit={(e) => { e.preventDefault(); entrar(); }}>
            <div className="wordmark">zoiudo<span>watch</span></div>
            <div className="eyebrow" style={{ margin: "6px 0 14px" }}>room {sala}</div>
            <label className="faint" style={{ fontSize: 13 }}>Your name</label>
            <input autoFocus value={nickTmp} onChange={(e) => setNickTmp(e.target.value)} maxLength={24} placeholder="e.g. Rodrigues" />
            <button className="btn btn-primary" type="submit" disabled={!nickTmp.trim()}>Join room</button>
            <div className="faint" style={{ fontSize: 12 }}>Everything you play, pause or skip is synced for everyone in the room.</div>
          </form>
        </div>
      )}
    </main>
  );
}
