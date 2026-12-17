import { auth } from "@/auth";
import { GoogleButton } from "@/components/AuthButtons";

export default async function Home() {
  const session = await auth();
  const logged = !!session?.user;

  return (
    <main className="wrap">

      {/* ── Topbar ── */}
      <div className="topbar anim-1">
        <div className="mark" style={{ marginBottom: 0 }}>
          <div className="glyph"><img src="/logo.png" alt="zoiudoAI" /></div>
          <div>
            <div className="wordmark">zoiudo<span>AI</span></div>
            <div className="eyebrow">bot + construtor</div>
          </div>
        </div>
        <div className="row">
          <a className="btn btn-ghost" href="/watch">zoiudowatch</a>
          <a className="btn btn-ghost" href="/termos">Termos</a>
          <a className="btn btn-ghost" href="/privacidade">Privacidade</a>
          {logged
            ? <a className="btn btn-primary" href="/dashboard">Painel →</a>
            : <GoogleButton />}
        </div>
      </div>

      <div className="divider" />

      {/* ── Hero ── */}
      <section className="hero" style={{ marginBottom: 28 }}>
        <div className="hero-badge anim-2">
          <span className="dot" />
          Powered by IA · feito no Discord
        </div>

        <h1 className="anim-3">
          Descreva seu servidor.<br />
          <span className="grad">A IA constrói em segundos.</span>
        </h1>

        <p className="lede anim-4">
          Escreva em português como quer o seu servidor — categorias, canais, cargos e permissões —
          e aplique com um clique. Ainda vem com <span className="gold">moderação</span>, comandos
          personalizados, boas-vindas e perfil do bot. Tudo no seu controle.
        </p>

        <div className={`card card-login anim-5`}>
          <div className="step-k">{logged ? "você já está logado" : "passo 1 de 2"}</div>
          <div className="row">
            {logged
              ? <a className="btn btn-primary" href="/dashboard">Ir para o painel →</a>
              : (
                <>
                  <GoogleButton />
                  <span className="faint" style={{ fontSize: 13 }}>
                    Não pedimos sua senha — só o login seguro do Google.
                  </span>
                </>
              )}
          </div>
        </div>
      </section>

      {/* ── Features ── */}
      <div className="eyebrow anim-5" style={{ marginBottom: 10, display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ color: "var(--accent)", fontSize: 14 }}>▸</span>
        O que você vai ter
      </div>

      <div className="feature-grid">
        <div className="feature anim-2">
          <div className="fi">🏗️</div>
          <h3>Construtor com IA</h3>
          <p>Monta categorias, canais e cargos a partir do seu texto.</p>
        </div>
        <div className="feature anim-3">
          <div className="fi">🛡️</div>
          <h3>Moderação</h3>
          <p>Lock, ban, kick, timeout, clear e mais — com permissões.</p>
        </div>
        <div className="feature anim-4">
          <div className="fi">✨</div>
          <h3>Comandos próprios</h3>
          <p>Crie comandos de texto, imagem, porcentagem e ação.</p>
        </div>
        <div className="feature anim-5">
          <div className="fi">👋</div>
          <h3>Boas-vindas</h3>
          <p>Mensagem em embed quando um membro entra, por servidor.</p>
        </div>
      </div>

      {/* ── Nota ── */}
      <div className="note anim-6" style={{ marginTop: 20 }}>
        🔒 Depois do Google, você conecta seu Discord e escolhe onde adicionar o bot.
        Nada é criado sem a sua confirmação.
      </div>

      {/* ── Footer ── */}
      <div className="footlinks">
        <a href="/termos">Termos de Serviço</a>
        <a href="/privacidade">Política de Privacidade</a>
      </div>

    </main>
  );
}
