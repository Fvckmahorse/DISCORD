"use client";
// zoiudowatch — the room: synced player + chat + who's online.
// Sync: the server keeps {playing, position, when it changed}. Each client polls every ~1s,
// estimates where the video should be right now and corrects play/pause/seek drift.

import { useCallback, useEffect, useRef, useState } from "react";
import type * as AblyT from "ably";
import { lerLink, nomeFonte } from "@/lib/watchSources";
import type { EstadoSala, Mensagem, Membro } from "@/lib/watch";
import { criarPlayer, criarEspectador, type Player, type EventoUsuario } from "../players";
import { Transmissor, Receptor, type SinalRTC } from "../transmissao";

function idAleatorio() {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
}
// SDK de dispositivo do Ably (o antigo e recusado nas contas novas: erro 40168), carregado do CDN
let ablyPromise: Promise<any> | null = null;
function carregarAbly(): Promise<any> {
  if (ablyPromise) return ablyPromise;
  ablyPromise = new Promise((resolve, reject) => {
    const w = window as any;
    if (w.AblyPubSub) return resolve(w.AblyPubSub);
    const sc = document.createElement("script");
    sc.src = "https://cdn.jsdelivr.net/npm/@ably/pubsub-device@3.4.0/dist/cdn/ably.min.js";
    sc.async = true;
    sc.onload = () => (w.AblyPubSub ? resolve(w.AblyPubSub) : reject(new Error("ably")));
    sc.onerror = () => { ablyPromise = null; reject(new Error("ably")); };
    document.head.appendChild(sc);
  });
  return ablyPromise;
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
  // "Share my file": quem compartilha (host) transmite; os outros recebem ao vivo
  const [espectadores, setEspectadores] = useState(0);
  const [estadoStream, setEstadoStream] = useState<Receptor["estado"] | "">("");
  const [precisaArquivo, setPrecisaArquivo] = useState(false);
  const [semSom, setSemSom] = useState(false);
  const [, setTique] = useState(0);
  const [arrasto, setArrasto] = useState<number | null>(null);
  const [demorando, setDemorando] = useState(false);
  const [diag, setDiag] = useState("");
  const [wifiLiberado, setWifiLiberado] = useState(true);
  const arrastoTimer = useRef<any>(null);
  const doSite = useRef(0);        // quando o proprio site deu play na imagem de quem assiste
  const verMostrada = useRef(0);
  const arquivoLocal = useRef<File | null>(null);
  const urlLocal = useRef("");
  const transmissor = useRef<Transmissor | null>(null);
  const receptor = useRef<Receptor | null>(null);
  const inputArquivo = useRef<HTMLInputElement>(null);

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
  // tempo real (Ably): avisa os outros na hora; o servidor (Upstash) guarda o estado pra quem entra depois
  const canal = useRef<AblyT.RealtimeChannel | null>(null);
  const aoVivo = useRef(false);
  const [modoAoVivo, setModoAoVivo] = useState(false);
  const publicar = (nome: string, dado: any) => {
    if (!aoVivo.current || !canal.current) return false;
    canal.current.publish(nome, dado).catch(() => {});
    return true;
  };
  const sinal = (s: Omit<SinalRTC, "de">) => { canal.current?.publish("rtc", { ...s, de: meRef.current }).catch(() => {}); };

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
    if (s.fonte?.tipo === "local") return; // arquivo compartilhado: quem tem o arquivo manda, os outros veem ao vivo
    if (Date.now() - ultimaAcao.current < 1200 && !forcar) return; // the person is using the controls right now
    const alvo = esperado(s);
    const d = p.tempo() - alvo;
    setDrift(d);
    // depois de pular, espera o player assentar antes de corrigir de novo (evita ficar pulando sem parar)
    const podePular = Date.now() - ultimoSeek.current > (forcar ? 300 : 4000);
    const pular = (t: number) => { if (!podePular) return; ultimoSeek.current = Date.now(); suprimir(1200); p.seek(t); };
    if (s.tocando) {
      const limite = p.carregando() ? 4 : forcar ? 0.5 : 1.2;
      if (Math.abs(d) > limite) { pular(alvo); p.taxa(1); }
      else if (Math.abs(d) > 0.15) p.taxa(1 - Math.max(-0.08, Math.min(0.08, d * 0.25)));
      else p.taxa(1);
      if (!p.tocando()) { suprimir(); p.play(); }
    } else {
      p.taxa(1);
      if (p.tocando()) { suprimir(); p.pause(); }
      // pausado nada sai do lugar sozinho: so corrige quando chega estado novo da sala
      // (antes a correcao periodica puxava de volta quem pulava com o video pausado)
      if (forcar && Math.abs(d) > 0.4) pular(alvo);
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
      const em = Math.max(Math.round(agoraServidor()), (atual?.ver || 0) + 1);
      if (atual) {
        const novo: EstadoSala = { ...atual, tocando, pos, em, ver: em, por: meRef.current, porNome: nickRef.current };
        stRef.current = novo; verAplicada.current = em; setSt(novo);
        publicar("st", novo); // chega nos outros em ~0,1s
      }
      try {
        const d = await api({ op: "estado", tocando, pos, em });
        if (d.st.ver >= verAplicada.current) { stRef.current = d.st; verAplicada.current = d.st.ver; setSt(d.st); }
      } catch {}
    }, 40);
  }, [api]);

  const aoMexer = useCallback(() => { ultimaAcao.current = Date.now(); }, []);

  // (re)create the player whenever the video changes
  const montarPlayer = useCallback((s: EstadoSala | null) => {
    const chave = chaveFonte(s);
    if (chave === fonteCarregada.current) return;
    fonteCarregada.current = chave;
    transmissor.current?.destruir(); transmissor.current = null;
    receptor.current?.destruir(); receptor.current = null;
    player.current?.destruir(); player.current = null;
    setAviso(""); setPrecisaArquivo(false); setEstadoStream(""); setEspectadores(0); setSemSom(false);
    if (!s?.fonte || !caixa.current) return;
    suprimir(2500);
    const f = s.fonte;
    if (f.tipo === "local") {
      if (f.host === meRef.current) {
        // eu compartilho: toco o arquivo daqui e transmito o que estiver tocando
        const arq = arquivoLocal.current;
        if (!arq) { setPrecisaArquivo(true); return; }
        if (urlLocal.current) URL.revokeObjectURL(urlLocal.current);
        urlLocal.current = URL.createObjectURL(arq);
        player.current = criarPlayer({
          container: caixa.current,
          fonte: { tipo: "arquivo", url: urlLocal.current, hls: false },
          suprimido,
          aoUsuario,
          aoMexer,
          aoAviso: setAviso,
          aoPronto: (p) => {
            if (transmissor.current || !p.elemento) return;
            try { transmissor.current = new Transmissor(p.elemento, sinal, setEspectadores); }
            catch (e: any) { setAviso(e.message); }
          },
        });
      } else {
        // outra pessoa compartilha: recebo o vídeo dela ao vivo
        player.current = criarEspectador(caixa.current, () => {
          const a = stRef.current;
          return { tocando: !!a?.tocando, tempo: a ? esperado(a) : 0 };
        });
        const v = player.current.elemento!;
        v.addEventListener("playing", () => setSemSom(false));
        // pausar/dar play pelo player do proprio aparelho (tela cheia do celular, teclado, PiP)
        // vira pedido pra quem compartilha, senao so a imagem local parava e o filme seguia
        doSite.current = Date.now();
        v.addEventListener("pause", () => {
          if (Date.now() - doSite.current < 2500 || receptor.current?.estado !== "ao vivo" || v.ended) return;
          comando("pause");
        });
        v.addEventListener("play", () => {
          if (Date.now() - doSite.current < 2500 || receptor.current?.estado !== "ao vivo") return;
          if (!stRef.current?.tocando) comando("play");
        });
        const r = new Receptor(f.host, v, sinal, (e) => {
          doSite.current = Date.now();
          setEstadoStream(e);
          if (e === "ao vivo") v.play().catch(() => { v.muted = true; v.play().catch(() => {}); setSemSom(true); });
        });
        r.aoDiag = setDiag;
        receptor.current = r;
        if (aoVivo.current) r.iniciar();
      }
      return;
    }
    player.current = criarPlayer({
      container: caixa.current,
      fonte: s.fonte,
      suprimido,
      aoUsuario,
      aoMexer,
      aoAviso: setAviso,
      aoPronto: () => { suprimir(1500); aplicar(stRef.current, true); },
    });
  }, [aoUsuario, aoMexer, aplicar]);

  // novo estado vindo da sala
  const receberEstado = useCallback((s: EstadoSala | null) => {
    if (!s) return;
    if (s.ver < verAplicada.current) return; // mais antigo que o que ja temos
    if (s.ver === verAplicada.current) { aplicar(s, false); return; }
    const mudouFonte = chaveFonte(s) !== fonteCarregada.current;
    stRef.current = s; setSt(s);
    if (mudouFonte) montarPlayer(s);
    if (s.por !== meRef.current || mudouFonte) aplicar(s, true);
    verAplicada.current = s.ver;
  }, [aplicar, montarPlayer]);

  const ajustarRelogio = (servidor: number, t0: number, t1: number) => {
    const rtt = t1 - t0;
    if (rtt > melhorRtt.current * 1.5) return;
    melhorRtt.current = Math.min(melhorRtt.current, rtt);
    const novo = servidor - (t0 + t1) / 2;
    offset.current = offset.current === 0 ? novo : offset.current * 0.6 + novo * 0.4;
  };

  // conexão com a sala: tempo real pelo Ably + leitura no servidor (rápida se o tempo real cair)
  useEffect(() => {
    if (!entrou || !me) return;
    let vivo = true;
    let timer: any, deriva: any;
    let cliente: AblyT.Realtime | null = null;

    const passo = async () => {
      contador.current++;
      const ping = !aoVivo.current && contador.current % 5 === 1;
      const t0 = Date.now();
      try {
        const q = new URLSearchParams({ me: meRef.current, nick: nickRef.current, desde: String(seq.current), ping: ping ? "1" : "0" });
        const r = await fetch(`/api/watch/${sala}?${q}`, { cache: "no-store" });
        const d = await r.json();
        if (!r.ok) throw new Error(d?.erro);
        if (!aoVivo.current) setOnline(true);
        ajustarRelogio(d.agora, t0, Date.now());
        if (d.msgs?.length) setMsgs((m) => juntar(m, d.msgs));
        seq.current = Math.max(seq.current, d.seq || 0);
        if (d.membros && !aoVivo.current) setMembros(d.membros);
        receberEstado(d.st);
      } catch {
        if (!aoVivo.current) setOnline(false);
      }
      if (!vivo) return;
      const oculto = typeof document !== "undefined" && document.hidden;
      // com o tempo real ligado a leitura e so pra acertar o relogio e conferir
      const intervalo = aoVivo.current ? 8000 : oculto ? 3000 : stRef.current?.tocando ? 1000 : 1500;
      timer = setTimeout(passo, intervalo);
    };

    const atualizarPresenca = async () => {
      if (!canal.current) return;
      try {
        const lista = await canal.current.presence.get();
        const vistos = new Map<string, Membro>();
        for (const p of lista) vistos.set(p.clientId, { id: p.clientId, nick: (p.data as any)?.nick || "Guest", t: Date.now() });
        setMembros([...vistos.values()]);
      } catch {}
    };

    const ligarTempoReal = async () => {
      try {
        const teste = await fetch(`/api/watch/${sala}/ably?me=${meRef.current}`, { cache: "no-store" });
        if (!teste.ok) return; // sem chave configurada: fica so na leitura
        const Ably = await carregarAbly();
        if (!vivo) return;
        const c: AblyT.Realtime = Ably.createClient({
          authUrl: `${location.origin}/api/watch/${sala}/ably`,
          authParams: { me: meRef.current },
          clientId: meRef.current,
          echoMessages: false,
        });
        cliente = c;
        c.connection.on((mud: AblyT.ConnectionStateChange) => {
          const ok = mud.current === "connected";
          aoVivo.current = ok; setModoAoVivo(ok);
          if (ok) { setOnline(true); if (receptor.current && receptor.current.estado !== "ao vivo") receptor.current.iniciar(); }
          else if (mud.current === "disconnected" || mud.current === "suspended") {
            // caiu: volta a ler rapido ate reconectar
            clearTimeout(timer); passo();
          }
        });
        const ch = c.channels.get(`watch:${sala}`);
        canal.current = ch;
        await ch.subscribe("st", (m: AblyT.Message) => receberEstado(m.data as EstadoSala));
        await ch.subscribe("msg", (m: AblyT.Message) => setMsgs((x) => juntar(x, [m.data as Mensagem])));
        await ch.subscribe("rtc", (m: AblyT.Message) => {
          const d = m.data as SinalRTC;
          if (!d || d.para !== meRef.current) return;
          if (d.tipo === "quer" || d.tipo === "answer") transmissor.current?.receber(d);
          else if (d.tipo === "offer") receptor.current?.receber(d);
          else { transmissor.current?.receber(d); receptor.current?.receber(d); }
        });
        // pedido de quem assiste (play/pausa/pular) pra quem compartilha o arquivo
        await ch.subscribe("cmd", (m: AblyT.Message) => {
          const d = m.data as { para: string; acao: string; t?: number };
          const v = player.current?.elemento;
          if (!d || d.para !== meRef.current || !transmissor.current || !v) return;
          if (d.acao === "play") v.play().catch(() => {});
          else if (d.acao === "pause") v.pause();
          else if (d.acao === "seek" && Number.isFinite(d.t)) {
            const t = Math.max(0, Math.min(Number(d.t), (v.duration || 1e9) - 0.5));
            if ((v as any).fastSeek && Math.abs(v.currentTime - t) > 30) (v as any).fastSeek(t); else v.currentTime = t;
          }
          aoUsuario("seek"); // avisa a sala na hora, sem esperar o evento do player
        });
        await ch.presence.subscribe(() => atualizarPresenca());
        await ch.presence.enter({ nick: nickRef.current });
        atualizarPresenca();
      } catch {}
    };

    api({ op: "entrou" }).then((d) => { if (d?.m) { setMsgs((x) => juntar(x, [d.m])); publicar("msg", d.m); } }).catch(() => {});
    passo();
    ligarTempoReal();
    // corrige pequenas diferenças entre os aparelhos o tempo todo
    deriva = setInterval(() => { if (aoVivo.current) aplicar(stRef.current, false); }, 1000);

    const sair = () => navigator.sendBeacon?.(`/api/watch/${sala}`, JSON.stringify({ op: "sair", me: meRef.current, nick: nickRef.current }));
    window.addEventListener("pagehide", sair);
    return () => {
      vivo = false; clearTimeout(timer); clearInterval(deriva);
      window.removeEventListener("pagehide", sair);
      try { canal.current?.presence.leave(); } catch {}
      try { cliente?.close(); } catch {}
      canal.current = null; aoVivo.current = false;
    };
  }, [entrou, me, sala, aplicar, receberEstado, api]);

  useEffect(() => () => {
    transmissor.current?.destruir(); receptor.current?.destruir(); player.current?.destruir();
    if (urlLocal.current) URL.revokeObjectURL(urlLocal.current);
  }, []);
  useEffect(() => {
    setDemorando(false);
    if (!estadoStream || estadoStream === "ao vivo") return;
    const t = setTimeout(() => setDemorando(true), 20000);
    return () => clearTimeout(t);
  }, [estadoStream]);
  // relógio da barra de quem assiste o arquivo compartilhado
  const assistindoArquivo = st?.fonte?.tipo === "local" && st.fonte.host !== me;
  useEffect(() => {
    if (!assistindoArquivo) return;
    const t = setInterval(() => {
      setTique((x) => x + 1);
      const v = player.current?.elemento;
      // a sala voltou a tocar: volta a imagem local tambem (ou mostra o quadro novo depois de um pulo)
      const a = stRef.current;
      const mudou = a && a.ver !== verMostrada.current;
      if (a) verMostrada.current = a.ver;
      if (v && v.paused && v.srcObject && receptor.current?.estado === "ao vivo" && (a?.tocando || mudou)) {
        doSite.current = Date.now(); v.play().catch(() => {});
      }
    }, 500);
    return () => clearInterval(t);
  }, [assistindoArquivo]);
  useEffect(() => { chatFim.current?.scrollIntoView({ block: "end" }); }, [msgs, aba]);

  const entrar = async () => {
    const n = nickTmp.trim().slice(0, 24);
    if (!n) return;
    setNick(n); nickRef.current = n; gravarLocal("zw_nick", n);
    setEntrou(true);
  };

  const colocarLink = async (link: string) => {
    setErroLink("");
    if (!lerLink(link)) { setErroLink("Link not recognized. Use YouTube, Google Drive or a direct video link (.mp4, .webm, .m3u8)."); return; }
    try {
      const d = await api({ op: "fonte", link });
      setLink("");
      publicar("st", d.st);
      if (d.m) { setMsgs((x) => juntar(x, [d.m])); publicar("msg", d.m); }
      stRef.current = d.st; verAplicada.current = d.st.ver; setSt(d.st);
      montarPlayer(d.st);
    } catch (err: any) { setErroLink(err.message); }
  };
  const trocarVideo = (e: React.FormEvent) => { e.preventDefault(); colocarLink(link); };

  // ?play=<link>: o app "Share app" do PC abre a sala ja com o video dele
  const playFeito = useRef(false);
  useEffect(() => {
    if (!entrou || !me || playFeito.current) return;
    let alvo = "";
    try { alvo = new URLSearchParams(location.search).get("play") || ""; } catch {}
    if (!alvo) return;
    playFeito.current = true;
    const t = setTimeout(() => {
      colocarLink(alvo);
      try { history.replaceState(null, "", location.pathname); } catch {}
    }, 1200);
    return () => clearTimeout(t);
  }, [entrou, me]);

  // escolhe um vídeo do computador e começa a transmitir pra sala
  const escolherArquivo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const arq = e.target.files?.[0];
    e.target.value = "";
    if (!arq) return;
    setErroLink("");
    if (!aoVivo.current) { setErroLink("Sharing a file needs the live connection (⚡ live). Wait a second and try again."); return; }
    const v0 = document.createElement("video");
    if (!(v0 as any).captureStream && !(v0 as any).mozCaptureStream) { setErroLink("Sharing a file works on a computer with Chrome, Edge or Firefox."); return; }
    // duração do arquivo (pra barra de quem assiste)
    const url = URL.createObjectURL(arq);
    const dur = await new Promise<number>((ok) => {
      v0.preload = "metadata"; v0.src = url;
      v0.onloadedmetadata = () => ok(v0.duration || 0);
      v0.onerror = () => ok(-1);
      setTimeout(() => ok(0), 6000);
    });
    URL.revokeObjectURL(url);
    if (dur < 0) { setErroLink("This browser can't play that file. MP4 (H.264) and WebM work everywhere; some MKV files don't."); return; }
    const reenvio = st?.fonte?.tipo === "local" && st.fonte.host === meRef.current && precisaArquivo;
    arquivoLocal.current = arq;
    if (reenvio) { fonteCarregada.current = ""; montarPlayer(stRef.current); return; }
    try {
      const d = await api({ op: "fonteLocal", nome: arq.name, dur });
      publicar("st", d.st);
      if (d.m) { setMsgs((x) => juntar(x, [d.m])); publicar("msg", d.m); }
      stRef.current = d.st; verAplicada.current = d.st.ver; setSt(d.st);
      montarPlayer(d.st);
    } catch (err: any) { setErroLink(err.message); }
  };

  // celular: em tela cheia deita a tela (funciona ate com a rotacao automatica desligada)
  const deitar = async () => {
    try { if (matchMedia("(pointer: coarse)").matches) await (screen.orientation as any)?.lock?.("landscape"); } catch {}
  };
  useEffect(() => {
    const mudou = () => {
      if (document.fullscreenElement || (document as any).webkitFullscreenElement) deitar();
      else { try { (screen.orientation as any)?.unlock?.(); } catch {} }
    };
    document.addEventListener("fullscreenchange", mudou);
    document.addEventListener("webkitfullscreenchange", mudou);
    return () => { document.removeEventListener("fullscreenchange", mudou); document.removeEventListener("webkitfullscreenchange", mudou); };
  }, []);

  // Mesmo Wi-Fi: o navegador esconde o endereco do PC na rede de casa (vira um nome ".local" que o celular nao entende)
  // e o roteador nao deixa o celular voltar pelo endereco de fora. Com a permissao do microfone o navegador mostra o
  // endereco de verdade e o celular conecta direto pelo Wi-Fi, sem servidor de repasse. Nada e gravado: o mic e fechado na hora.
  useEffect(() => {
    if (!st || st.fonte?.tipo !== "local" || st.fonte.host !== me) return;
    (navigator.permissions as any)?.query?.({ name: "microphone" })
      .then((r: any) => setWifiLiberado(r.state === "granted"))
      .catch(() => setWifiLiberado(false));
  }, [st?.fonte, me]);
  const liberarWifi = async () => {
    try {
      const m = await navigator.mediaDevices.getUserMedia({ audio: true });
      m.getTracks().forEach((t) => t.stop());
      setWifiLiberado(true);
      // recomeca a transmissao: quem assiste reconecta sozinho, agora pelo caminho de casa
      const v = player.current?.elemento;
      if (v && transmissor.current) {
        transmissor.current.destruir();
        transmissor.current = new Transmissor(v, sinal, setEspectadores);
      }
    } catch { setAviso("Microphone permission was blocked. Allow it in the address bar (🔒) and try again."); }
  };

  const comando = (acao: "play" | "pause" | "seek", t?: number) => {
    const f = stRef.current?.fonte;
    if (f?.tipo !== "local") return;
    publicar("cmd", { para: f.host, acao, t });
  };
  const telaCheia = () => {
    const v = player.current?.elemento as any;
    const box = caixa.current?.parentElement as any;
    if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); return; }
    const req = box?.requestFullscreen || box?.webkitRequestFullscreen;
    if (req) Promise.resolve(req.call(box, { navigationUI: "hide" })).then(deitar).catch(() => v?.webkitEnterFullscreen?.());
    else v?.webkitEnterFullscreen?.(); // iPhone: tela cheia do proprio video (gira sozinha)
  };

  const mandar = async (e: React.FormEvent) => {
    e.preventDefault();
    const t = txt.trim();
    if (!t) return;
    setTxt("");
    try {
      const d = await api({ op: "chat", txt: t });
      if (d.m) { setMsgs((m) => juntar(m, [d.m])); publicar("msg", d.m); }
    } catch {}
  };

  const compartilhar = async () => {
    const url = `${location.origin}/watch/${sala}`;
    if (navigator.share && /Mobi|Android|iPhone/i.test(navigator.userAgent)) {
      try { await navigator.share({ title: "zoiudowatch", text: "Watch with me 🍿", url }); return; } catch {}
    }
    try { await navigator.clipboard.writeText(url); setCopiado(true); setTimeout(() => setCopiado(false), 1800); } catch {}
  };

  const fl = st?.fonte?.tipo === "local" ? st.fonte : null;
  const souHost = !!fl && fl.host === me;
  const syncTxt = fl ? (souHost ? (espectadores ? `sharing to ${espectadores}` : "sharing · waiting for viewers") : estadoStream === "ao vivo" ? "streaming" : estadoStream === "sem sinal" ? "reconnecting…" : "connecting…") : !st?.fonte ? "" : !online ? "reconnecting…" : !player.current?.sincronizavel ? "not synced" : Math.abs(drift) < 0.6 ? "in sync" : `syncing (${drift > 0 ? "+" : ""}${drift.toFixed(1)}s)`;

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
                <div>Paste a link below or share a video from your computer</div>
                <div className="faint" style={{ fontSize: 13 }}>YouTube · Google Drive · video links · your own files</div>
              </div>
            )}
            {fl && souHost && precisaArquivo && (
              <div className="zw-vazio">
                <div className="zw-vazio-icone">📁</div>
                <div>Pick <b>{fl.nome}</b> again to keep sharing it</div>
                <button className="btn btn-primary" style={{ justifySelf: "center" }} onClick={() => inputArquivo.current?.click()}>Choose file</button>
              </div>
            )}
            {fl && !souHost && estadoStream !== "ao vivo" && (
              <div className="zw-vazio">
                <div className="zw-vazio-icone">📡</div>
                <div>{estadoStream === "sem sinal" ? `Reconnecting to ${fl.hostNome}…` : `Connecting to ${fl.hostNome}'s video…`}</div>
                <div className="faint" style={{ fontSize: 13 }}>{fl.nome}</div>
                {diag && <div className="faint" style={{ fontSize: 11, fontFamily: "var(--mono)" }}>{diag}</div>}
                {demorando && <div className="faint" style={{ fontSize: 12, maxWidth: 360 }}>Taking long? Some mobile networks block direct connections. Try Wi-Fi, or ask {fl.hostNome} to reload.</div>}
              </div>
            )}
            {fl && !souHost && semSom && (
              <button className="zw-som" onClick={() => { const v = player.current?.elemento; if (v) { v.muted = false; v.play().catch(() => {}); setSemSom(false); } }}>🔇 Tap to turn on the sound</button>
            )}
            {fl && !souHost && estadoStream === "ao vivo" && (
              <div className="zw-toque" onClick={() => comando(st!.tocando ? "pause" : "play")} onDoubleClick={telaCheia} />
            )}
            {fl && !souHost && estadoStream === "ao vivo" && (
              <div className="zw-controles">
                <button onClick={() => comando(st!.tocando ? "pause" : "play")} title={st!.tocando ? "Pause" : "Play"}>{st!.tocando ? "❚❚" : "▶"}</button>
                <span className="zw-tempo">{fmt(arrasto ?? esperado(st!))}</span>
                <button onClick={() => comando("seek", Math.max(0, esperado(st!) - 10))} title="Back 10s">−10</button>
                <button onClick={() => comando("seek", esperado(st!) + 10)} title="Forward 10s">+10</button>
                <input type="range" min={0} max={Math.max(1, fl.dur || esperado(st!) + 60)} step={1}
                  value={arrasto ?? Math.min(esperado(st!), fl.dur || Infinity)}
                  onChange={(e) => {
                    const t = Number(e.target.value); setArrasto(t);
                    clearTimeout(arrastoTimer.current);
                    arrastoTimer.current = setTimeout(() => { comando("seek", t); setTimeout(() => setArrasto(null), 1200); }, 250);
                  }} />
                <span className="zw-tempo">{fl.dur ? fmt(fl.dur) : "--:--"}</span>
                <button onClick={telaCheia} title="Fullscreen">⛶</button>
              </div>
            )}
          </div>

          <div className="zw-status">
            <span>{st?.fonte ? <>Playing from <b>{nomeFonte(st.fonte)}</b>{st.porNome ? <> · last action by {st.porNome}</> : null}</> : "Nothing playing yet"}</span>
            <span className="row" style={{ gap: 6 }}>
              {modoAoVivo && <span className="zw-sync ok" title="Real-time sync">⚡ live</span>}
              {syncTxt && <span className={`zw-sync ${syncTxt === "in sync" ? "ok" : ""}`}>{syncTxt}</span>}
            </span>
          </div>
          {aviso && <div className="note zw-aviso">⚠️ {aviso}</div>}

          <form className="zw-link" onSubmit={trocarVideo}>
            <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="Paste a YouTube, Google Drive or video link…" inputMode="url" />
            <button className="btn btn-primary" type="submit">Watch</button>
            <button className="btn btn-ghost zw-arquivo" type="button" onClick={() => inputArquivo.current?.click()} title="Stream a video file from this computer to everyone in the room">📁 Share my file</button>
            <input ref={inputArquivo} type="file" accept="video/*,.mkv,.mov,.m4v" hidden onChange={escolherArquivo} />
          </form>
          {souHost && !precisaArquivo && (
            <div className="faint" style={{ fontSize: 12, marginTop: 6 }}>
              You're streaming <b>{fl!.nome}</b> from this computer. Keep this tab open — everyone sees what plays here.
            </div>
          )}
          <div className="faint" style={{ fontSize: 12, marginTop: 6 }}>
            Friends in other houses stuck on “connecting”? Use the <a href="/zoiudowatch-share.bat" download style={{ color: "var(--accent)" }}>Share app for Windows</a>: it gives your file a link that works on any internet, no upload.
          </div>
          {souHost && !precisaArquivo && !wifiLiberado && (
            <div className="note zw-aviso" style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              <span>📶 Phone on the <b>same Wi-Fi</b> stuck on “connecting”? Your browser hides this computer from devices at home until you allow the microphone. Nothing is recorded — it's closed right away.</span>
              <button className="btn btn-primary" onClick={liberarWifi}>Allow same Wi-Fi</button>
            </div>
          )}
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
