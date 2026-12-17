"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

function codigo() {
  const a = new Uint8Array(6);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");
}

export default function WatchHome() {
  const router = useRouter();
  const [nick, setNick] = useState("");
  const [sala, setSala] = useState("");
  const [erro, setErro] = useState("");

  useEffect(() => { try { setNick(localStorage.getItem("zw_nick") || ""); } catch {} }, []);
  const salvarNick = () => { try { if (nick.trim()) localStorage.setItem("zw_nick", nick.trim().slice(0, 24)); } catch {} };

  const criar = () => { salvarNick(); router.push(`/watch/${codigo()}`); };
  const entrar = (e: React.FormEvent) => {
    e.preventDefault();
    let s = sala.trim().toLowerCase();
    const m = s.match(/\/watch\/([a-z0-9]{4,12})/);
    if (m) s = m[1];
    if (!/^[a-z0-9]{4,12}$/.test(s)) { setErro("Room codes have 4–12 letters or numbers."); return; }
    salvarNick(); router.push(`/watch/${s}`);
  };

  return (
    <main className="wrap zw-home">
      <div className="topbar anim-1">
        <a href="/watch" className="mark" style={{ marginBottom: 0 }}>
          <div className="glyph"><img src="/logo.png" alt="" /></div>
          <div>
            <div className="wordmark">zoiudo<span>watch</span></div>
            <div className="eyebrow">watch together</div>
          </div>
        </a>
        <a className="btn btn-ghost" href="/">zoiudoAI</a>
      </div>
      <div className="divider" />

      <section className="hero" style={{ marginBottom: 28 }}>
        <div className="hero-badge anim-2"><span className="dot" /> PC + phone · in sync</div>
        <h1 className="anim-3">Watch anything together.<br /><span className="grad">Perfectly in sync.</span></h1>
        <p className="lede anim-4">
          Create a room, send the link and press play. YouTube, Google Drive and direct video links play
          at the same time for everyone — pause, skip and chat together, from any device.
        </p>

        <div className="card card-login anim-5 zw-home-card">
          <label className="faint" style={{ fontSize: 13 }}>Your name</label>
          <input value={nick} onChange={(e) => setNick(e.target.value)} maxLength={24} placeholder="e.g. Rodrigues" />
          <button className="btn btn-primary" onClick={criar}>Create a room →</button>
          <div className="divider" style={{ margin: "6px 0" }} />
          <form onSubmit={entrar} className="zw-home-join">
            <input value={sala} onChange={(e) => { setSala(e.target.value); setErro(""); }} placeholder="Room code or link" />
            <button className="btn btn-ghost" type="submit">Join</button>
          </form>
          {erro && <div className="zw-erro">{erro}</div>}
        </div>
      </section>

      <div className="feature-grid">
        <div className="feature anim-2"><div className="fi">▶️</div><h3>YouTube</h3><p>Any public video, synced to the second.</p></div>
        <div className="feature anim-3"><div className="fi">📁</div><h3>Google Drive</h3><p>Your own movies and videos shared with a link.</p></div>
        <div className="feature anim-4"><div className="fi">🔗</div><h3>Video links</h3><p>.mp4, .webm and .m3u8 streams.</p></div>
        <div className="feature anim-5"><div className="fi">💬</div><h3>Chat</h3><p>Talk while you watch, on PC or phone.</p></div>
      </div>
    </main>
  );
}
