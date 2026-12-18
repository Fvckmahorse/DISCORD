@echo off
title zoiudowatch
powershell -STA -NoProfile -ExecutionPolicy Bypass -Command "$t=[IO.File]::ReadAllText('%~f0'); $i=$t.IndexOf('#ZW'+'PS'); Invoke-Expression $t.Substring($i)"
exit /b
#ZWPS
# zoiudowatch - compartilhar um video do PC por link, sem upload.
# Abre um servidorzinho so pra esse arquivo e cria um link publico temporario (Cloudflare Tunnel, gratis, sem conta).
# Quem assiste puxa o video direto do teu PC pelo link. Fechou esta janela, o link morre.

$ErrorActionPreference = "Stop"
$Host.UI.RawUI.WindowTitle = "zoiudowatch - compartilhar arquivo"
Add-Type -AssemblyName System.Windows.Forms

function Fim($msg) { Write-Host ""; Write-Host $msg -ForegroundColor Red; Read-Host "Aperte Enter pra fechar"; exit 1 }

# 1) escolher o video
$dlg = New-Object System.Windows.Forms.OpenFileDialog
$dlg.Title = "Escolha o video pra assistir junto"
$dlg.Filter = "Videos (*.mp4;*.webm;*.m4v;*.mov;*.mkv)|*.mp4;*.webm;*.m4v;*.mov;*.mkv|Todos os arquivos (*.*)|*.*"
if ($dlg.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 0 }
$arquivo = $dlg.FileName
$ext = [IO.Path]::GetExtension($arquivo).ToLower()
if ($ext -notin @(".mp4", ".webm", ".m4v", ".mov", ".mkv")) { $ext = ".mp4" }
$nome = "video$ext"
Write-Host ""
Write-Host "Video: $arquivo" -ForegroundColor Cyan
if ($ext -eq ".mkv") { Write-Host "Aviso: alguns .mkv nao tocam no navegador (principalmente no iPhone). .mp4 funciona em tudo." -ForegroundColor Yellow }

# 2) cloudflared (programa oficial da Cloudflare que cria o link publico)
$pasta = Join-Path $env:LOCALAPPDATA "zoiudowatch"
New-Item -ItemType Directory -Force -Path $pasta | Out-Null
$cf = Join-Path $pasta "cloudflared.exe"
if (-not (Test-Path $cf)) {
  Write-Host "Baixando o cloudflared da Cloudflare (so na primeira vez, ~60 MB)..." -ForegroundColor Cyan
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $ProgressPreference = "SilentlyContinue"
    Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe" -OutFile "$cf.part"
    Move-Item -Force "$cf.part" $cf
  } catch { Fim "Nao consegui baixar o cloudflared: $($_.Exception.Message)" }
}

# 3) servidor do arquivo (aceita varias pessoas ao mesmo tempo e pular pra qualquer parte do video)
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Net;
using System.Threading;

public static class ZoiudoServidor {
  static HttpListener l;
  static string caminho, nomeUrl, tipo;
  public static int Pedidos = 0;
  public static long Enviado = 0;
  const long PEDACO = 16L * 1024 * 1024; // respostas de ate 16 MB: pular no video fica rapido e o tunel nao corta

  public static void Iniciar(string arq, string nome, string mime, int porta) {
    caminho = arq; nomeUrl = "/" + nome; tipo = mime;
    l = new HttpListener();
    l.Prefixes.Add("http://localhost:" + porta + "/");
    l.Start();
    var t = new Thread(() => {
      while (l.IsListening) {
        try { var c = l.GetContext(); ThreadPool.QueueUserWorkItem(_ => Servir(c)); } catch { }
      }
    });
    t.IsBackground = true;
    t.Start();
  }

  public static void Parar() { try { l.Stop(); } catch { } }

  static void Servir(HttpListenerContext c) {
    var res = c.Response;
    try {
      res.AddHeader("Access-Control-Allow-Origin", "*");
      res.AddHeader("Access-Control-Allow-Headers", "Range");
      res.AddHeader("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges");
      res.AddHeader("Accept-Ranges", "bytes");
      res.AddHeader("Cache-Control", "no-store");
      if (c.Request.HttpMethod == "OPTIONS") { res.StatusCode = 204; res.Close(); return; }
      if (c.Request.Url.AbsolutePath != nomeUrl) { res.StatusCode = 404; res.Close(); return; }
      Interlocked.Increment(ref Pedidos);
      using (var fs = new FileStream(caminho, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, 1 << 16)) {
        long tam = fs.Length, ini = 0, fim = tam - 1;
        string r = c.Request.Headers["Range"];
        bool parcial = r != null && r.StartsWith("bytes=");
        if (parcial) {
          string[] p = r.Substring(6).Split(',')[0].Split('-');
          if (p[0].Trim() == "") { long n = long.Parse(p[1]); ini = Math.Max(0, tam - n); fim = tam - 1; }
          else {
            ini = long.Parse(p[0]);
            fim = (p.Length > 1 && p[1].Trim() != "") ? long.Parse(p[1]) : tam - 1;
            fim = Math.Min(fim, ini + PEDACO - 1);
          }
          if (fim >= tam) fim = tam - 1;
          if (ini >= tam || ini > fim) {
            res.StatusCode = 416; res.AddHeader("Content-Range", "bytes */" + tam); res.Close(); return;
          }
          res.StatusCode = 206;
          res.AddHeader("Content-Range", "bytes " + ini + "-" + fim + "/" + tam);
        } else {
          res.StatusCode = 200;
        }
        res.ContentType = tipo;
        res.SendChunked = false;
        res.ContentLength64 = fim - ini + 1;
        if (c.Request.HttpMethod == "HEAD") { res.Close(); return; }
        fs.Seek(ini, SeekOrigin.Begin);
        var buf = new byte[256 * 1024];
        long falta = fim - ini + 1;
        var saida = res.OutputStream;
        while (falta > 0) {
          int n = fs.Read(buf, 0, (int)Math.Min(buf.Length, falta));
          if (n <= 0) break;
          saida.Write(buf, 0, n);
          falta -= n;
          Interlocked.Add(ref Enviado, n);
        }
        saida.Close();
      }
    } catch {
      try { res.Abort(); } catch { }
    }
  }
}
'@

$mime = @{ ".mp4" = "video/mp4"; ".m4v" = "video/mp4"; ".mov" = "video/quicktime"; ".webm" = "video/webm"; ".mkv" = "video/x-matroska" }[$ext]
$porta = Get-Random -Minimum 20000 -Maximum 40000
try { [ZoiudoServidor]::Iniciar($arquivo, $nome, $mime, $porta) } catch { Fim "Nao consegui abrir o servidor local: $($_.Exception.Message)" }

# 4) link publico
Get-Process cloudflared -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $cf } | Stop-Process -Force -ErrorAction SilentlyContinue
$log = Join-Path $pasta "tunel.log"
Remove-Item $log -ErrorAction SilentlyContinue
Write-Host "Criando o link publico..." -ForegroundColor Cyan
$proc = Start-Process -FilePath $cf -ArgumentList @("tunnel", "--no-autoupdate", "--url", "http://localhost:$porta", "--http-host-header", "localhost:$porta") `
  -RedirectStandardError $log -NoNewWindow -PassThru

$base = $null
for ($i = 0; $i -lt 60 -and -not $base; $i++) {
  Start-Sleep -Milliseconds 500
  if ($proc.HasExited) { break }
  if (Test-Path $log) {
    $m = Select-String -Path $log -Pattern "https://[a-z0-9-]+\.trycloudflare\.com" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($m) { $base = $m.Matches[0].Value }
  }
}
if (-not $base) {
  [ZoiudoServidor]::Parar()
  try { $proc | Stop-Process -Force } catch {}
  Fim "Nao consegui criar o link. Veja $log"
}

$link = "$base/$nome"
try { Set-Clipboard -Value $link } catch {}

# espera o link ficar no ar (leva alguns segundos pra Cloudflare espalhar)
Write-Host "Esperando o link ficar no ar..." -ForegroundColor Cyan
for ($i = 0; $i -lt 30; $i++) {
  try { $r = Invoke-WebRequest -UseBasicParsing -Method Head -Uri $link -TimeoutSec 5; if ($r.StatusCode -lt 400) { break } } catch {}
  Start-Sleep -Seconds 1
}

$letras = "abcdefghijkmnpqrstuvwxyz23456789"
$sala = -join (1..6 | ForEach-Object { $letras[(Get-Random -Maximum $letras.Length)] })
$salaUrl = "https://zoiudoresenhudo.com/watch/$sala"
try { Start-Process ("$salaUrl" + "?play=" + [uri]::EscapeDataString($link)) } catch {}
Clear-Host
Write-Host ""
Write-Host "  PRONTO! Link do video (ja copiado):" -ForegroundColor Green
Write-Host ""
Write-Host "  $link" -ForegroundColor White
Write-Host ""
Write-Host "  Abri uma sala nova no navegador com o video ja colocado:" -ForegroundColor Gray
Write-Host "  $salaUrl" -ForegroundColor White
Write-Host "  Manda o link da sala pros amigos (botao Invite)." -ForegroundColor Gray
Write-Host "  Em outra sala: cole o link do video e clique Watch." -ForegroundColor Gray
Write-Host "  Todo mundo assiste sincronizado, de qualquer internet, e pode pular/pausar." -ForegroundColor Gray
Write-Host ""
Write-Host "  Deixe esta janela aberta enquanto assistem. Fechou, o link para de funcionar." -ForegroundColor Yellow
Write-Host "  Aperte Q pra parar." -ForegroundColor Yellow
Write-Host ""

try {
  while ($true) {
    Start-Sleep -Milliseconds 1000
    if ($proc.HasExited) { Write-Host "O tunel caiu. Rode de novo pra gerar outro link." -ForegroundColor Red; break }
    $mb = [math]::Round([ZoiudoServidor]::Enviado / 1MB)
    Write-Host -NoNewline "`r  Enviado: $mb MB   "
    if ([Console]::KeyAvailable) { $k = [Console]::ReadKey($true); if ($k.Key -eq "Q") { break } }
  }
} finally {
  [ZoiudoServidor]::Parar()
  try { $proc | Stop-Process -Force } catch {}
}
