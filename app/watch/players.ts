"use client";
// zoiudowatch — players controláveis (YouTube e <video>) com a mesma interface,
// pra sincronização tratar os dois do mesmo jeito.

import type { FonteVideo } from "@/lib/watchSources";

export type EventoUsuario = "play" | "pause" | "seek";

export interface Player {
  pronto: boolean;
  sincronizavel: boolean;
  tempo(): number;
  tocando(): boolean;
  carregando(): boolean;
  play(): void;
  pause(): void;
  seek(t: number): void;
  taxa(r: number): void;
  destruir(): void;
  elemento?: HTMLVideoElement;
}

type Opts = {
  container: HTMLElement;
  fonte: FonteVideo;
  suprimido: () => boolean;
  aoUsuario: (e: EventoUsuario) => void;
  aoPronto: (p: Player) => void;
  aoMexer?: () => void; // a pessoa comecou a mexer (ex.: arrastando a barra): nao corrigir agora
  aoAviso: (msg: string) => void;
};

let ytPromise: Promise<any> | null = null;
function carregarYT(): Promise<any> {
  if (ytPromise) return ytPromise;
  ytPromise = new Promise((resolve) => {
    const w = window as any;
    if (w.YT?.Player) return resolve(w.YT);
    const anterior = w.onYouTubeIframeAPIReady;
    w.onYouTubeIframeAPIReady = () => { anterior?.(); resolve(w.YT); };
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(s);
  });
  return ytPromise;
}

function criarYouTube(o: Opts & { fonte: Extract<FonteVideo, { tipo: "youtube" }> }): Player {
  const alvo = document.createElement("div");
  o.container.appendChild(alvo);
  let yt: any = null;
  let destruido = false;
  let ultimoT = 0, ultimoQuando = performance.now(), ultimoEstado = -1;
  let ultimoComando = 0; // quando o site mandou play/pause/seek sozinho
  let timer: any = null;
  const comando = () => { ultimoComando = performance.now(); };
  const p: Player = {
    pronto: false,
    sincronizavel: true,
    tempo: () => (yt?.getCurrentTime ? yt.getCurrentTime() || 0 : 0),
    tocando: () => yt?.getPlayerState?.() === 1 || yt?.getPlayerState?.() === 3,
    carregando: () => yt?.getPlayerState?.() === 3,
    play: () => { comando(); yt?.playVideo?.(); },
    pause: () => { comando(); yt?.pauseVideo?.(); },
    seek: (t) => { comando(); yt?.seekTo?.(Math.max(0, t), true); ultimoT = t; ultimoQuando = performance.now(); },
    taxa: () => {},
    destruir: () => { destruido = true; clearInterval(timer); try { yt?.destroy?.(); } catch {} alvo.remove(); },
  };
  carregarYT().then((YT) => {
    if (destruido) return;
    yt = new YT.Player(alvo, {
      videoId: o.fonte.id,
      width: "100%",
      height: "100%",
      playerVars: { playsinline: 1, rel: 0, modestbranding: 1, origin: location.origin },
      events: {
        onReady: () => {
          p.pronto = true;
          o.aoPronto(p);
          // YouTube não avisa quando a pessoa arrasta a barra: percebe pelo salto no tempo
          timer = setInterval(() => {
            if (!yt?.getCurrentTime) return;
            const t = yt.getCurrentTime() || 0;
            const est = yt.getPlayerState?.();
            const agora = performance.now();
            const esperado = ultimoT + (ultimoEstado === 1 ? (agora - ultimoQuando) / 1000 : 0);
            // so conta como "a pessoa arrastou a barra" com o player estavel (tocando/pausado),
            // longe de qualquer comando do proprio site (senao os dois aparelhos ficam se corrigindo em loop)
            const estavel = (est === 1 || est === 2) && est === ultimoEstado;
            const longeDoSite = agora - ultimoComando > 1500 && !o.suprimido();
            // pausado o tempo nao anda: qualquer mudanca e a pessoa pulando (inclusive pulos curtos de 5/10s)
            if (est === 2 && ultimoEstado === 2 && longeDoSite && Math.abs(t - ultimoT) > 0.3) o.aoUsuario("seek");
            else if (estavel && agora - ultimoComando > 3000 && Math.abs(t - esperado) > 2 && !o.suprimido()) o.aoUsuario("seek");
            ultimoT = t; ultimoQuando = agora; ultimoEstado = est;
          }, 500);
        },
        onStateChange: (e: any) => {
          const antes = ultimoEstado;
          ultimoEstado = e.data; ultimoT = yt?.getCurrentTime?.() || 0; ultimoQuando = performance.now();
          if (o.suprimido() || performance.now() - ultimoComando < 1500) return;
          if (e.data === 1) o.aoUsuario("play");
          else if (e.data === 0) o.aoUsuario("pause");
          // pausado -> carregando -> pausado = a pessoa pulou com o video pausado
          else if (e.data === 2) o.aoUsuario(antes === 3 ? "seek" : "pause");
          else if (e.data === 3) o.aoMexer?.();
        },
        onError: () => o.aoAviso("YouTube won't play this video here (the owner may have blocked embedding)."),
      },
    });
  });
  return p;
}

function criarVideo(o: Opts): Player {
  const v = document.createElement("video");
  v.controls = true;
  v.playsInline = true;
  v.preload = "auto";
  v.setAttribute("playsinline", "");
  if (!(o.fonte.tipo === "arquivo" && o.fonte.url.startsWith("blob:"))) v.crossOrigin = "anonymous";
  o.container.appendChild(v);
  let hls: any = null;
  let destruido = false;
  // comandos que o proprio site mandou: o evento que eles geram nao conta como acao da pessoa
  const esperando = { play: 0, pause: 0, seek: 0 };
  const espera = (k: keyof typeof esperando) => {
    esperando[k]++;
    setTimeout(() => { if (esperando[k] > 0) esperando[k]--; }, 1500);
  };
  const p: Player = {
    pronto: false,
    sincronizavel: true,
    tempo: () => v.currentTime || 0,
    tocando: () => !v.paused && !v.ended,
    carregando: () => v.readyState < 3,
    play: () => {
      if (!v.paused) return;
      espera("play");
      v.play().catch(() => o.aoAviso("Tap the video to allow playback with sound."));
    },
    pause: () => { if (v.paused) return; espera("pause"); v.pause(); },
    seek: (t) => { espera("seek"); try { v.currentTime = Math.max(0, t); } catch {} },
    taxa: (r) => { if (Math.abs(v.playbackRate - r) > 0.001) v.playbackRate = r; },
    destruir: () => { destruido = true; try { hls?.destroy(); } catch {} v.removeAttribute("src"); v.load(); v.remove(); },
    elemento: v,
  };
  const avisar = (ev: EventoUsuario, k: keyof typeof esperando) => () => {
    if (esperando[k] > 0) { esperando[k]--; return; }
    if (!p.pronto) return;
    o.aoUsuario(ev);
  };
  v.addEventListener("play", avisar("play", "play"));
  v.addEventListener("pause", avisar("pause", "pause"));
  v.addEventListener("seeking", () => { if (esperando.seek === 0 && p.pronto) o.aoMexer?.(); });
  v.addEventListener("seeked", avisar("seek", "seek"));
  v.addEventListener("loadedmetadata", () => { if (!p.pronto) { p.pronto = true; o.aoPronto(p); } });

  const f = o.fonte;
  if (f.tipo === "drive") {
    const chave = process.env.NEXT_PUBLIC_GDRIVE_API_KEY;
    v.removeAttribute("crossorigin");
    v.src = chave
      ? `https://www.googleapis.com/drive/v3/files/${f.id}?alt=media&key=${chave}`
      : `https://drive.google.com/uc?export=download&id=${f.id}`;
    v.addEventListener("error", () => {
      if (destruido) return;
      // não deu pra pegar o arquivo direto: mostra o player do próprio Drive (sem sincronizar)
      v.remove();
      const ifr = document.createElement("iframe");
      ifr.src = `https://drive.google.com/file/d/${f.id}/preview`;
      ifr.allow = "autoplay; fullscreen";
      ifr.allowFullscreen = true;
      o.container.appendChild(ifr);
      p.sincronizavel = false;
      p.pronto = true;
      o.aoPronto(p);
      o.aoAviso("This Drive file opened in Google's own player, which can't be synced. Make sure it is shared as \"Anyone with the link\".");
    }, { once: true });
  } else if (f.tipo === "arquivo") {
    if (f.hls && !v.canPlayType("application/vnd.apple.mpegurl")) {
      import("hls.js").then(({ default: Hls }) => {
        if (destruido) return;
        if (Hls.isSupported()) { hls = new Hls(); hls.loadSource(f.url); hls.attachMedia(v); }
        else o.aoAviso("This browser can't play .m3u8 streams.");
      });
    } else {
      v.src = f.url;
    }
    v.addEventListener("error", () => {
      if (v.crossOrigin) { v.removeAttribute("crossorigin"); v.load(); return; }
      o.aoAviso("Couldn't open this video. The link must point straight to the file and allow playback on other sites.");
    });
  }
  return p;
}

/** Quem assiste o arquivo que outra pessoa compartilha: o vídeo chega ao vivo, os controles mandam pedido pra ela. */
export function criarEspectador(container: HTMLElement, estado: () => { tocando: boolean; tempo: number }): Player {
  const v = document.createElement("video");
  v.playsInline = true;
  v.autoplay = true;
  v.setAttribute("playsinline", "");
  container.appendChild(v);
  return {
    pronto: true,
    sincronizavel: false,
    tempo: () => estado().tempo,
    tocando: () => estado().tocando,
    carregando: () => false,
    play: () => {},
    pause: () => {},
    seek: () => {},
    taxa: () => {},
    destruir: () => { try { (v.srcObject as MediaStream | null)?.getTracks().forEach((t) => t.stop()); } catch {} v.srcObject = null; v.remove(); },
    elemento: v,
  };
}

export function criarPlayer(o: Opts): Player {
  if (o.fonte.tipo === "youtube") return criarYouTube(o as any);
  return criarVideo(o);
}
