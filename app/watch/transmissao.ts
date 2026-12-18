"use client";
// zoiudowatch — "Share my file": quem tem o arquivo transmite o vídeo direto pro navegador dos outros (WebRTC).
// O arquivo nunca sobe pra servidor nenhum: o vídeo sai do PC de quem compartilha, ao vivo, e o WebRTC
// ajusta a qualidade sozinho conforme a internet. A conversa pra ligar os aparelhos passa pelo canal da sala (Ably).

export type SinalRTC = {
  de: string;
  para: string;
  tipo: "quer" | "offer" | "answer" | "ice" | "tchau";
  sdp?: string;
  cand?: RTCIceCandidateInit | null;
};
type Enviar = (s: Omit<SinalRTC, "de">) => void;

const ICE_PADRAO: RTCIceServer[] = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
  { urls: "stun:stun.cloudflare.com:3478" },
];
let iceCache: Promise<RTCIceServer[]> | null = null;
// ?relay=1 na URL: obriga a passar pelo servidor de repasse (pra testar)
const soRelay = () => { try { return new URLSearchParams(location.search).has("relay"); } catch { return false; } };
const config = async (): Promise<RTCConfiguration> => ({ iceServers: await servidoresIce(), bundlePolicy: "max-bundle", ...(soRelay() ? { iceTransportPolicy: "relay" as const } : {}) });
export function servidoresIce(): Promise<RTCIceServer[]> {
  if (!iceCache) {
    iceCache = fetch("/api/watch/ice", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => (d?.iceServers?.length ? d.iceServers : ICE_PADRAO))
      .catch(() => ICE_PADRAO);
  }
  return iceCache;
}

// codecs com decodificação por hardware primeiro (menos CPU e bateria em filme longo)
function preferirCodecs(t: RTCRtpTransceiver) {
  try {
    const caps = (RTCRtpSender as any).getCapabilities?.("video");
    if (!caps?.codecs || !t.setCodecPreferences) return;
    const ordem = ["video/H264", "video/VP9", "video/VP8", "video/AV1"];
    const lista = [...caps.codecs].sort((a: any, b: any) => {
      const ia = ordem.indexOf(a.mimeType), ib = ordem.indexOf(b.mimeType);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    t.setCodecPreferences(lista);
  } catch {}
}

/** Quem compartilha o arquivo: manda o que o <video> local está tocando pra cada pessoa da sala. */
export class Transmissor {
  private peers = new Map<string, { pc: RTCPeerConnection; video: RTCRtpSender; audio: RTCRtpSender; fila: RTCIceCandidateInit[] }>();
  private stream: MediaStream | null = null;
  private morto = false;

  constructor(private video: HTMLVideoElement, private enviar: Enviar, private aoMudar: (n: number) => void) {
    servidoresIce();
    const cap = (video as any).captureStream || (video as any).mozCaptureStream;
    if (!cap) throw new Error("This browser can't share a local file (use Chrome, Edge or Firefox on a computer).");
    this.stream = cap.call(video) as MediaStream;
    // as faixas de vídeo/áudio do captureStream aparecem quando o vídeo começa: troca nos peers sem renegociar
    this.stream.addEventListener("addtrack", () => this.atualizarFaixas());
    this.stream.addEventListener("removetrack", () => this.atualizarFaixas());
    video.addEventListener("loadeddata", () => this.atualizarFaixas());
  }

  get espectadores() { return this.peers.size; }

  private faixas() {
    const v = this.stream?.getVideoTracks()[0] || null;
    const a = this.stream?.getAudioTracks()[0] || null;
    if (v && "contentHint" in v) (v as any).contentHint = "motion";
    return { v, a };
  }

  private atualizarFaixas() {
    const { v, a } = this.faixas();
    for (const p of this.peers.values()) {
      if (p.video.track !== v) p.video.replaceTrack(v).catch(() => {});
      if (p.audio.track !== a) p.audio.replaceTrack(a).catch(() => {});
    }
  }

  async receber(s: SinalRTC) {
    if (this.morto) return;
    if (s.tipo === "quer") return this.conectar(s.de);
    const p = this.peers.get(s.de);
    if (!p) return;
    if (s.tipo === "answer" && s.sdp) {
      await p.pc.setRemoteDescription({ type: "answer", sdp: s.sdp }).catch(() => {});
      for (const c of p.fila.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
      this.ajustarQualidade(p.video, p.audio);
    } else if (s.tipo === "ice") {
      if (!s.cand) return;
      if (p.pc.remoteDescription) await p.pc.addIceCandidate(s.cand).catch(() => {});
      else p.fila.push(s.cand);
    } else if (s.tipo === "tchau") {
      this.fechar(s.de);
    }
  }

  private async conectar(quem: string) {
    this.fechar(quem);
    const pc = new RTCPeerConnection(await config());
    const { v, a } = this.faixas();
    const tv = pc.addTransceiver(v || "video", { direction: "sendonly", streams: this.stream ? [this.stream] : [] });
    const ta = pc.addTransceiver(a || "audio", { direction: "sendonly", streams: this.stream ? [this.stream] : [] });
    if (!v) tv.sender.replaceTrack(null).catch(() => {});
    if (!a) ta.sender.replaceTrack(null).catch(() => {});
    preferirCodecs(tv);
    const p = { pc, video: tv.sender, audio: ta.sender, fila: [] as RTCIceCandidateInit[] };
    this.peers.set(quem, p);
    this.aoMudar(this.peers.size);
    pc.onicecandidate = (e) => this.enviar({ para: quem, tipo: "ice", cand: e.candidate ? e.candidate.toJSON() : null });
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") { if (this.peers.get(quem)?.pc === pc) this.fechar(quem); }
      if (pc.connectionState === "connected") this.economizarSeRepasse(pc, p.video);
    };
    const oferta = await pc.createOffer();
    await pc.setLocalDescription(oferta);
    this.enviar({ para: quem, tipo: "offer", sdp: pc.localDescription?.sdp });
  }

  // qualidade alta pra filme: até ~6 Mbps em 1080p, áudio estéreo bom; o WebRTC reduz sozinho se a internet apertar
  private async ajustarQualidade(video: RTCRtpSender, audio: RTCRtpSender) {
    try {
      const pv = video.getParameters();
      if (!pv.encodings?.length) pv.encodings = [{}];
      pv.encodings[0].maxBitrate = 6_000_000;
      pv.encodings[0].maxFramerate = 30;
      (pv as any).degradationPreference = "balanced";
      await video.setParameters(pv);
    } catch {}
    try {
      const pa = audio.getParameters();
      if (!pa.encodings?.length) pa.encodings = [{}];
      pa.encodings[0].maxBitrate = 192_000;
      await audio.setParameters(pa);
    } catch {}
  }

  // passando pelo servidor de repasse (TURN) cada GB custa: manda mais leve (~2,2 Mbps, ainda bom em 720p/1080p)
  private async economizarSeRepasse(pc: RTCPeerConnection, video: RTCRtpSender) {
    try {
      const st = await pc.getStats();
      let par: any = null;
      st.forEach((r: any) => { if (r.type === "candidate-pair" && r.state === "succeeded" && (r.nominated || r.selected)) par = r; });
      if (!par) return;
      const loc: any = st.get(par.localCandidateId), rem: any = st.get(par.remoteCandidateId);
      if (loc?.candidateType !== "relay" && rem?.candidateType !== "relay") return;
      const pv = video.getParameters();
      if (!pv.encodings?.length) pv.encodings = [{}];
      pv.encodings[0].maxBitrate = 2_200_000;
      await video.setParameters(pv);
    } catch {}
  }

  fechar(quem: string) {
    const p = this.peers.get(quem);
    if (!p) return;
    this.peers.delete(quem);
    try { p.pc.close(); } catch {}
    this.aoMudar(this.peers.size);
  }

  destruir() {
    this.morto = true;
    for (const q of [...this.peers.keys()]) { this.enviar({ para: q, tipo: "tchau" }); this.fechar(q); }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }
}

/** Quem assiste: recebe o vídeo de quem compartilhou. */
export class Receptor {
  private pc: RTCPeerConnection | null = null;
  private fila: RTCIceCandidateInit[] = [];
  private pedido: any = null;
  private recebeuOferta = false;
  private pronta = false;
  private morto = false;
  estado: "conectando" | "ao vivo" | "sem sinal" = "conectando";
  diag = "";
  private pedidos = 0;
  private vigia: any = null;
  private cands = { host: 0, srflx: 0, relay: 0 };
  aoDiag: (d: string) => void = () => {};
  private marcar(d: string) { this.diag = d; this.aoDiag(d); }

  constructor(
    private host: string,
    private video: HTMLVideoElement,
    private enviar: Enviar,
    private aoEstado: (e: Receptor["estado"]) => void,
  ) { servidoresIce(); }

  /** pede o vídeo e repete até quem compartilha responder (pode ainda estar conectando no canal) */
  iniciar() {
    if (this.morto) return;
    this.recebeuOferta = false;
    this.mudar("conectando");
    const pedir = () => {
      if (this.morto || this.recebeuOferta) return;
      this.pedidos++;
      this.marcar(`asking for the video (${this.pedidos})${this.pedidos > 3 ? " · the sharer isn't answering — they may need to reload" : ""}`);
      this.enviar({ para: this.host, tipo: "quer" });
      this.pedido = setTimeout(pedir, 3000);
    };
    clearTimeout(this.pedido);
    pedir();
  }

  private mudar(e: Receptor["estado"]) { this.estado = e; this.aoEstado(e); }

  async receber(s: SinalRTC) {
    if (this.morto || s.de !== this.host) return;
    if (s.tipo === "offer" && s.sdp) {
      this.recebeuOferta = true;
      this.pedidos = 0;
      // a partir daqui os candidatos de rede de quem compartilha ficam guardados ate a conexao nova ficar pronta
      // (antes eles chegavam enquanto a conexao ainda estava sendo criada e eram jogados fora: ficava "connecting" pra sempre)
      this.pronta = false;
      this.fila = [];
      clearTimeout(this.pedido);
      this.cands = { host: 0, srflx: 0, relay: 0 };
      this.marcar("got an answer · connecting…");
      // se em 15s nao ligar, comeca de novo (alguns celulares ficam presos em "checking" pra sempre)
      clearTimeout(this.vigia);
      this.vigia = setTimeout(() => {
        if (!this.morto && this.estado !== "ao vivo") { this.marcar("stuck connecting · retrying"); this.iniciar(); }
      }, 15000);
      try { this.pc?.close(); } catch {}
      this.pc = null;
      const pc = new RTCPeerConnection(await config());
      this.pc = pc;
      const ms = new MediaStream();
      pc.ontrack = (e) => {
        ms.addTrack(e.track);
        // filme não precisa de atraso mínimo: um pouco de "colchão" deixa a imagem e o som bem mais lisos
        try { (e.receiver as any).jitterBufferTarget = 400; } catch {}
        if (this.video.srcObject !== ms) this.video.srcObject = ms;
        this.video.play().catch(() => {});
      };
      pc.onicecandidate = (e) => {
        const tipo = / typ (host|srflx|relay)/.exec(e.candidate?.candidate || "")?.[1] as keyof Receptor["cands"] | undefined;
        if (tipo) this.cands[tipo]++;
        this.enviar({ para: this.host, tipo: "ice", cand: e.candidate ? e.candidate.toJSON() : null });
      };
      pc.oniceconnectionstatechange = () => {
        if (this.pc !== pc) return;
        const c = this.cands;
        this.marcar(`network: ${pc.iceConnectionState} · paths ${c.host}/${c.srflx}/${c.relay}${c.relay ? "" : " (no relay server)"}`);
      };
      pc.onconnectionstatechange = () => {
        if (this.pc !== pc) return;
        if (pc.connectionState === "connected") { clearTimeout(this.vigia); this.mudar("ao vivo"); }
        else if (pc.connectionState === "failed") { this.mudar("sem sinal"); setTimeout(() => this.iniciar(), 1500); }
        else if (pc.connectionState === "disconnected") {
          this.mudar("sem sinal");
          setTimeout(() => { if (this.pc === pc && pc.connectionState !== "connected") this.iniciar(); }, 4000);
        }
      };
      await pc.setRemoteDescription({ type: "offer", sdp: s.sdp });
      this.pronta = true;
      for (const c of this.fila.splice(0)) await pc.addIceCandidate(c).catch(() => {});
      const resp = await pc.createAnswer();
      await pc.setLocalDescription(resp);
      this.enviar({ para: this.host, tipo: "answer", sdp: pc.localDescription?.sdp });
    } else if (s.tipo === "ice") {
      if (!s.cand) return;
      if (this.pc && this.pronta) await this.pc.addIceCandidate(s.cand).catch(() => {});
      else this.fila.push(s.cand);
    } else if (s.tipo === "tchau") {
      this.mudar("sem sinal");
      try { this.pc?.close(); } catch {}
      this.pc = null;
      setTimeout(() => this.iniciar(), 2000);
    }
  }

  destruir() {
    this.morto = true;
    clearTimeout(this.pedido); clearTimeout(this.vigia);
    if (this.pc) this.enviar({ para: this.host, tipo: "tchau" });
    try { this.pc?.close(); } catch {}
    this.pc = null;
  }
}
