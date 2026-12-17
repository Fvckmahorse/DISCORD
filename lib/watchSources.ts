// zoiudowatch — reconhece o link colado (YouTube, Google Drive ou arquivo de vídeo direto).
// Usado no cliente e no servidor (sem dependências).

export type FonteVideo =
  | { tipo: "youtube"; id: string; url: string }
  | { tipo: "drive"; id: string; url: string }
  | { tipo: "arquivo"; url: string; hls: boolean }
  // arquivo do PC de alguém, transmitido ao vivo pelo navegador dele (url so identifica)
  | { tipo: "local"; nome: string; host: string; hostNome: string; dur?: number; url: string };

const YT_ID = /^[A-Za-z0-9_-]{11}$/;

function idYoutube(u: URL): string | null {
  const host = u.hostname.replace(/^www\.|^m\.|^music\./, "");
  if (host === "youtu.be") return u.pathname.slice(1).split("/")[0] || null;
  if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (u.pathname === "/watch") return u.searchParams.get("v");
    const m = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/?#]+)/);
    if (m) return m[1];
  }
  return null;
}

function idDrive(u: URL): string | null {
  if (!/(^|\.)drive\.google\.com$|(^|\.)docs\.google\.com$/.test(u.hostname)) return null;
  const m = u.pathname.match(/\/file\/d\/([A-Za-z0-9_-]{10,})/);
  if (m) return m[1];
  const q = u.searchParams.get("id");
  if (q && /^[A-Za-z0-9_-]{10,}$/.test(q)) return q;
  return null;
}

export function lerLink(texto: string): FonteVideo | null {
  const bruto = (texto || "").trim();
  if (!bruto) return null;
  if (YT_ID.test(bruto)) return { tipo: "youtube", id: bruto, url: `https://youtu.be/${bruto}` };
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(bruto) ? bruto : `https://${bruto}`);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const yt = idYoutube(u);
  if (yt && YT_ID.test(yt)) return { tipo: "youtube", id: yt, url: `https://youtu.be/${yt}` };
  const dr = idDrive(u);
  if (dr) return { tipo: "drive", id: dr, url: `https://drive.google.com/file/d/${dr}/view` };
  const caminho = u.pathname.toLowerCase();
  if (/\.(mp4|webm|m4v|mov|ogv|ogg|mkv|m3u8)$/.test(caminho)) {
    return { tipo: "arquivo", url: u.toString(), hls: caminho.endsWith(".m3u8") };
  }
  return null;
}

export function nomeFonte(f: FonteVideo | null | undefined): string {
  if (!f) return "nothing";
  if (f.tipo === "youtube") return "YouTube";
  if (f.tipo === "drive") return "Google Drive";
  if (f.tipo === "local") return `${f.hostNome}'s file`;
  return f.hls ? "stream (HLS)" : "video file";
}
