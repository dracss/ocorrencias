'use strict';
/* Página pública: registro de ocorrências.
   Fluxo: o registro é salvo primeiro no aparelho (IndexedDB) e depois enviado ao Supabase.
   Sem internet, fica na fila e é enviado quando a conexão voltar. */

const MAX_FOTOS = 3, MAX_MB = 15, LADO_MAX = 1280, QUALIDADE_JPEG = 0.72;
const EM_QUADRO = (() => { try { return window.self !== window.top; } catch (_) { return true; } })();

/* ===================== Fila local (IndexedDB) ===================== */
const FILA = {
  db: null, memoria: null,
  abrir() {
    return new Promise((res, rej) => {
      if (!('indexedDB' in window)) return rej(new Error('sem IndexedDB'));
      const r = indexedDB.open('ocorrencias_fila', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('registros', {keyPath: 'id'});
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  tx(modo, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction('registros', modo); const req = fn(t.objectStore('registros')); let out;
      if (req) req.onsuccess = () => { out = req.result; };
      t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('operação cancelada'));
    });
  },
  todos()   { return this.memoria ? Promise.resolve([...this.memoria.values()]) : this.tx('readonly', s => s.getAll()); },
  salvar(r) { if (this.memoria) { this.memoria.set(r.id, r); return Promise.resolve(); } return this.tx('readwrite', s => s.put(r)); }
};

/* ===================== Estado ===================== */
let modoLoc = 'gps';
let gps = null;          // {lat, lon, precisao, endereco, rua, origem}
let fotos = [];          // [{blob, url, nome}]
let processandoFotos = false, salvando = false, sincronizando = false;

function gerarId(d) {
  const b = crypto.getRandomValues(new Uint8Array(6));
  return `OC-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${Array.from(b, x => (x % 36).toString(36)).join('').toUpperCase()}`;
}

/* ===================== Localização ===================== */
function definirModo(m) {
  modoLoc = m;
  $('modo-gps').setAttribute('aria-pressed', m === 'gps');
  $('modo-manual').setAttribute('aria-pressed', m === 'manual');
  $('bloco-gps').classList.toggle('oculto', m !== 'gps');
  $('bloco-manual').classList.toggle('oculto', m !== 'manual');
  limparErros();
}

/* ----- Ambiente do aparelho: sistema, navegador e apps com navegador embutido ----- */
const UA = navigator.userAgent || '';
const AMBIENTE = (() => {
  const ios = /iPhone|iPad|iPod/i.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/i.test(UA);
  // navegadores embutidos de apps (Instagram, Facebook, TikTok, LinkedIn etc.) e WebViews do Android
  const app = (UA.match(/Instagram|FBAN|FBAV|FB_IAB|FBIOS|Messenger|TikTok|musical_ly|BytedanceWebview|LinkedInApp|Snapchat|Line\/|MicroMessenger|Twitter|Pinterest|GSA\//i) || [''])[0];
  const webview = android && /; wv\)/.test(UA);
  const nomesApp = {Instagram: 'Instagram', FBAN: 'Facebook', FBAV: 'Facebook', FB_IAB: 'Facebook', FBIOS: 'Facebook', Messenger: 'Messenger', TikTok: 'TikTok',
                    musical_ly: 'TikTok', BytedanceWebview: 'TikTok', LinkedInApp: 'LinkedIn', Snapchat: 'Snapchat', 'Line/': 'LINE', MicroMessenger: 'WeChat',
                    Twitter: 'X (Twitter)', Pinterest: 'Pinterest', 'GSA/': 'app do Google'};
  let navegador = 'outro';
  if (/SamsungBrowser/i.test(UA)) navegador = 'samsung';
  else if (/CriOS/i.test(UA)) navegador = 'chrome-ios';
  else if (/FxiOS|Firefox/i.test(UA)) navegador = 'firefox';
  else if (/EdgA|EdgiOS|Edg\//i.test(UA)) navegador = 'edge';
  else if (/OPR|Opera/i.test(UA)) navegador = 'opera';
  else if (ios && /Safari/i.test(UA)) navegador = 'safari';
  else if (/Chrome/i.test(UA)) navegador = 'chrome';
  return {ios, android, emApp: !!app || webview, nomeApp: nomesApp[app] || (webview ? 'o aplicativo' : ''), navegador};
})();

// Passo a passo para liberar a localização, conforme o aparelho
function instrucoesLocalizacao() {
  const a = AMBIENTE, itens = [];
  if (a.emApp) itens.push(`<strong>Abra a página no navegador.</strong> Você está vendo esta página dentro de ${esc(a.nomeApp)}, que costuma bloquear o GPS. ${a.ios
      ? 'Toque no botão de menu (⋯ ou o ícone de compartilhar) e escolha <em>Abrir no Safari</em> ou <em>Abrir no navegador</em>.'
      : 'Use o botão abaixo ou, no menu (⋮) do aplicativo, escolha <em>Abrir no Chrome</em> ou <em>Abrir no navegador</em>.'}`);
  if (a.ios) {
    itens.push('<strong>Ligue a localização do iPhone:</strong> Ajustes, Privacidade e Segurança, Serviços de Localização (ativado).');
    if (a.navegador === 'chrome-ios') itens.push('<strong>Libere para o Chrome:</strong> Ajustes, Privacidade e Segurança, Serviços de Localização, Chrome, marque <em>Durante o Uso</em>.');
    else if (a.navegador === 'firefox') itens.push('<strong>Libere para o Firefox:</strong> Ajustes, Privacidade e Segurança, Serviços de Localização, Firefox, marque <em>Durante o Uso</em>.');
    else itens.push('<strong>Libere para o Safari:</strong> Ajustes, Privacidade e Segurança, Serviços de Localização, <em>Sites do Safari</em>, marque <em>Durante o Uso</em> (ou <em>Perguntar na Próxima Vez</em>).',
                    '<strong>Desbloqueie este site:</strong> no Safari, toque em <em>aA</em> (ou no ícone ao lado do endereço), <em>Ajustes do Site</em>, <em>Localização</em>, e escolha <em>Perguntar</em> ou <em>Permitir</em>.');
  } else if (a.android) {
    itens.push('<strong>Ligue a localização do aparelho:</strong> puxe a barra de notificações e ative <em>Localização</em>.');
    if (a.navegador === 'samsung') itens.push('<strong>Desbloqueie este site:</strong> no Samsung Internet, toque no menu (≡), <em>Configurações</em>, <em>Sites e downloads</em> (ou <em>Privacidade</em>), <em>Permissões do site</em>, <em>Localização</em>, e remova o bloqueio deste endereço.');
    else itens.push('<strong>Desbloqueie este site:</strong> toque no ícone à esquerda do endereço (cadeado ou ajustes), depois em <em>Permissões</em> e ative <em>Localização</em>. Se não aparecer, abra o menu ⋮, <em>Configurações</em>, <em>Configurações do site</em>, <em>Localização</em>, e libere este endereço.');
    itens.push(`<strong>Libere para o navegador:</strong> Configurações do Android, <em>Apps</em>, ${a.navegador === 'samsung' ? 'Samsung Internet' : a.navegador === 'firefox' ? 'Firefox' : 'Chrome'}, <em>Permissões</em>, <em>Localização</em>, marque <em>Permitir durante o uso</em>.`);
  } else {
    itens.push('<strong>Desbloqueie este site:</strong> clique no ícone à esquerda do endereço, procure <em>Localização</em> e escolha <em>Permitir</em>. Depois recarregue a página.');
  }
  itens.push('Depois volte aqui e toque em <strong>Capturar minha localização</strong>. Se nada funcionar, cole as coordenadas no campo abaixo ou digite o endereço.');
  return '<ol style="padding-left:20px;margin:8px 0 0">' + itens.map(i => `<li style="margin-bottom:6px">${i}</li>`).join('') + '</ol>';
}

// Link que abre esta página no Chrome a partir do navegador embutido de um app (Android)
function linkAbrirNoChrome() {
  return `intent://${location.host}${location.pathname}${location.search}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(location.href)};end`;
}

function mostrarAvisoApp() {
  if (!AMBIENTE.emApp) return;
  msg($('aviso-navegador'), 'aviso', `Você abriu esta página dentro de ${esc(AMBIENTE.nomeApp)}. Para usar o GPS, abra no navegador do celular. ` +
    (AMBIENTE.android ? `<div class="linha-btn"><a class="btn" href="${linkAbrirNoChrome()}">Abrir no Chrome</a><button type="button" class="btn sec" data-copiar-link>Copiar link</button></div>`
                      : 'Toque no menu (⋯) e escolha <em>Abrir no Safari</em>.<div class="linha-btn"><button type="button" class="btn sec" data-copiar-link>Copiar link</button></div>'));
}

// Verifica, antes do toque, se o navegador já bloqueou a localização para este site
let estadoPermissao = 'desconhecido';
async function verificarPermissao() {
  try {
    if (!navigator.permissions || !navigator.permissions.query) return;
    const p = await navigator.permissions.query({name: 'geolocation'});
    const aplicar = () => {
      estadoPermissao = p.state;
      if (p.state === 'denied' && modoLoc === 'gps' && !gps) {
        msg($('gps-status'), 'aviso', 'O navegador está bloqueando a localização para este site, por isso não vai aparecer a pergunta. Siga os passos abaixo para liberar, ou cole as coordenadas ou <button type="button" class="link" data-ir-manual>digite o endereço</button>.');
        $('gps-ajuda').open = true;
      } else if (p.state !== 'denied' && $('gps-status').textContent.includes('está bloqueando')) msg($('gps-status'), '', '');
    };
    aplicar(); p.onchange = aplicar;
  } catch (_) {}
}

function capturarGPS() {
  const st = $('gps-status'), btn = $('btn-gps');
  const sugestao = ' Você também pode colar as coordenadas abaixo ou <button type="button" class="link" data-ir-manual>digitar o endereço</button>.';
  if (!('geolocation' in navigator)) { msg(st, 'aviso', 'Este navegador não oferece GPS.' + sugestao); $('coord-manual').open = true; return; }
  if (!window.isSecureContext) { msg(st, 'erro', 'O GPS só funciona em endereço seguro (https). Abra https://' + esc(location.host + location.pathname) + '.' + sugestao); return; }
  btn.disabled = true; btn.textContent = 'Aguardando autorização e GPS...';
  msg(st, 'info', 'Se o celular perguntar, toque em <strong>Permitir</strong> (ou <em>Durante o uso</em>).');
  const inicio = Date.now();

  const sucesso = pos => {
    btn.disabled = false; btn.textContent = 'Capturar novamente';
    const {latitude, longitude, accuracy} = pos.coords;
    gps = {lat: latitude, lon: longitude, precisao: Math.round(accuracy), endereco: '', rua: '', origem: 'gps'};
    renderGPS(); limparErros(); $('gps-ajuda').open = false;
    msg(st, accuracy > 100 ? 'aviso' : 'ok', accuracy > 100
      ? `Localização obtida com baixa precisão (± ${Math.round(accuracy)} m). Se puder, ative a localização precisa do aparelho e toque em "Capturar novamente".`
      : 'Localização obtida.');
    buscarEndereco(latitude, longitude);
  };
  const falha = (err, segundaTentativa) => {
    // GPS demorou ou não achou sinal: tenta uma vez com precisão menor (rede/Wi-Fi), que responde mais rápido
    if (!segundaTentativa && (err.code === 2 || err.code === 3)) {
      msg(st, 'info', 'O GPS está demorando. Tentando pela rede do celular...');
      navigator.geolocation.getCurrentPosition(sucesso, e => falha(e, true), {enableHighAccuracy: false, timeout: 15000, maximumAge: 120000});
      return;
    }
    btn.disabled = false; btn.textContent = 'Tentar novamente';
    if (err.code === 1) {
      // recusa em menos de ~1 s: o navegador nem mostrou a pergunta (bloqueio anterior, app ou sistema)
      const semPergunta = Date.now() - inicio < 1000;
      msg(st, 'erro', (AMBIENTE.emApp
          ? `O navegador de ${esc(AMBIENTE.nomeApp)} bloqueou a localização. Abra esta página no navegador do celular (aviso no topo).`
          : semPergunta
            ? 'O celular bloqueou a localização sem perguntar. Isso acontece quando ela já foi negada antes, ou quando o navegador está sem permissão nos ajustes do aparelho. Veja como liberar logo abaixo.'
            : 'A localização foi negada. Se foi sem querer, veja abaixo como liberar e toque em "Tentar novamente".') + sugestao);
      $('gps-ajuda').open = true; $('coord-manual').open = true;
    } else if (err.code === 2) {
      msg(st, 'erro', 'Não foi possível determinar a posição. Verifique se a localização do aparelho está ligada (veja abaixo).' + sugestao);
      $('gps-ajuda').open = true;
    } else {
      msg(st, 'erro', 'O GPS não respondeu a tempo. Tente de novo em área aberta.' + sugestao);
    }
  };
  navigator.geolocation.getCurrentPosition(sucesso, e => falha(e, false), {enableHighAccuracy: true, timeout: 20000, maximumAge: 0});
}

// Endereço aproximado pelo OpenStreetMap (opcional, só com internet)
async function buscarEndereco(lat, lon) {
  if (!navigator.onLine) return;
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}&accept-language=pt-BR&zoom=18`, {signal: ctrl.signal, headers: {Accept: 'application/json'}});
    if (!r.ok) return;
    const j = await r.json(), a = j.address || {};
    if (!gps || gps.lat !== lat) return;
    gps.endereco = j.display_name || ''; gps.rua = a.road || '';
    const bairro = a.suburb || a.neighbourhood || a.quarter || a.city_district || '';
    const cidade = a.city || a.town || a.village || a.municipality || '';
    if (bairro && !$('gps-bairro').value) $('gps-bairro').value = bairro;
    if (cidade && !$('gps-cidade').value) $('gps-cidade').value = cidade;
    renderGPS();
  } catch (_) {} finally { clearTimeout(t); }
}

function renderGPS() {
  const el = $('gps-resultado');
  if (!gps) { el.classList.add('oculto'); el.innerHTML = ''; return; }
  el.classList.remove('oculto');
  el.innerHTML = `Latitude: ${gps.lat.toFixed(6)}<br>Longitude: ${gps.lon.toFixed(6)}<br>Precisão: ${gps.precisao == null ? 'informada manualmente' : '± ' + gps.precisao + ' m'}` +
    (gps.endereco ? `<br>Endereço aproximado: ${esc(gps.endereco)}` : '') +
    `<br><a href="${linkMapa(gps.lat, gps.lon)}" target="_blank" rel="noopener">Conferir no mapa</a>`;
}

// Coordenadas digitadas ou links do Google Maps / OpenStreetMap
function lerCoordenadas(txt) {
  let t = String(txt || ''); try { t = decodeURIComponent(t); } catch (_) {}
  const pares = [/[?&]mlat=(-?\d+(?:\.\d+)?)&mlon=(-?\d+(?:\.\d+)?)/, /@(-?\d+\.\d+),(-?\d+\.\d+)/,
                 /(-?\d+\.\d+)\s*[,;\s]\s*(-?\d+\.\d+)/, /(-?\d+,\d+)\s*[;\s]\s*(-?\d+,\d+)/];
  for (const re of pares) {
    const m = t.match(re);
    if (m) { const lat = parseFloat(m[1].replace(',', '.')), lon = parseFloat(m[2].replace(',', '.')); if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return {lat, lon}; }
  }
  return null;
}
function usarCoordenadasColadas() {
  const c = lerCoordenadas($('coord-texto').value), st = $('gps-status');
  if (!c) { msg(st, 'erro', 'Não reconheci coordenadas nesse texto. Use o formato <code>-3.7319, -38.5267</code> ou cole o link do mapa.'); return; }
  gps = {lat: c.lat, lon: c.lon, precisao: null, endereco: '', rua: '', origem: 'coladas'};
  renderGPS(); limparErros(); msg(st, 'ok', 'Coordenadas registradas. Confira o ponto no mapa antes de enviar.');
  buscarEndereco(c.lat, c.lon);
}

/* ===================== Fotos ===================== */
function carregarImagem(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('decodificação')); };
    img.src = url;
  });
}
async function comprimir(file) {  // reduz para LADO_MAX px e converte para JPEG
  const img = await carregarImagem(file);
  const f = Math.min(1, LADO_MAX / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.round(img.naturalWidth * f), h = Math.round(img.naturalHeight * f);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(img, 0, 0, w, h);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', QUALIDADE_JPEG));
  if (!blob) throw new Error('compressão'); return blob;
}
async function adicionarFotos(lista) {
  if (processandoFotos) return;
  processandoFotos = true; atualizarBotoesFoto();
  const avisos = []; msg($('fotos-msg'), 'info', 'Processando foto(s)...');
  for (const f of lista) {
    if (fotos.length >= MAX_FOTOS) { avisos.push(`"${esc(f.name)}" não foi incluída: o limite é de ${MAX_FOTOS} fotos. Remova uma para adicionar outra.`); continue; }
    if (!f.type || !f.type.startsWith('image/')) { avisos.push(`"${esc(f.name)}" não é uma imagem.`); continue; }
    if (f.size > MAX_MB * 1048576) { avisos.push(`"${esc(f.name)}" tem ${fmtTam(f.size)}; o máximo é ${MAX_MB} MB.`); continue; }
    try { const blob = await comprimir(f); fotos.push({blob, url: URL.createObjectURL(blob), nome: f.name}); }
    catch (_) { avisos.push(`Não foi possível abrir "${esc(f.name)}". Use JPG, PNG ou WEBP (fotos HEIC podem não abrir fora do Safari).`); }
  }
  processandoFotos = false; renderFotos();
  msg($('fotos-msg'), avisos.length ? 'aviso' : '', avisos.join('<br>'));
}
function renderFotos() {
  $('fotos-prev').innerHTML = fotos.map((f, i) =>
    `<div class="foto"><img src="${f.url}" alt="Foto ${i + 1}"><button type="button" data-remover="${i}" aria-label="Remover foto ${i + 1}">×</button><span class="tam">${fmtTam(f.blob.size)}</span></div>`).join('');
  $('fotos-cont').textContent = `${fotos.length} de ${MAX_FOTOS} fotos`;
  atualizarBotoesFoto();
}
function atualizarBotoesFoto() { const c = fotos.length >= MAX_FOTOS || processandoFotos; $('btn-camera').disabled = c; $('btn-galeria').disabled = c; }
function removerFoto(i) { URL.revokeObjectURL(fotos[i].url); fotos.splice(i, 1); renderFotos(); msg($('fotos-msg'), '', ''); }

/* ===================== Validação ===================== */
function limparErros() {
  document.querySelectorAll('.campo-erro').forEach(e => { e.classList.remove('campo-erro'); e.removeAttribute('aria-invalid'); });
  document.querySelectorAll('[data-erro]').forEach(e => e.remove());
  $('resumo-erros').classList.add('oculto');
}
function validar() {
  limparErros(); const erros = [];
  const marcar = (id, texto) => {
    const el = $(id); el.classList.add('campo-erro'); el.setAttribute('aria-invalid', 'true');
    const d = document.createElement('div'); d.className = 'erro-txt'; d.dataset.erro = ''; d.textContent = texto;
    (el.closest('.linha-btn') || el).insertAdjacentElement('afterend', d); erros.push({id, texto});
  };
  if ($('ajustar-data').checked) {
    const v = $('data').value;
    if (!v) marcar('data', 'Informe a data e a hora.');
    else if (new Date(v) > new Date(Date.now() + 5 * 60000)) marcar('data', 'A data não pode estar no futuro.');
  }
  if (modoLoc === 'gps') { if (!gps) marcar('btn-gps', 'Capture a localização pelo GPS, cole as coordenadas ou troque para "Digitar endereço".'); }
  else {
    if ($('m-rua').value.trim().length < 3) marcar('m-rua', 'Informe a rua, avenida ou rodovia.');
    if (!$('m-bairro').value.trim()) marcar('m-bairro', 'Informe o bairro (ou a localidade, em área rural).');
    if (!$('m-cidade').value.trim()) marcar('m-cidade', 'Informe a cidade.');
  }
  if (!$('tipo').value) marcar('tipo', 'Selecione o tipo de problema.');
  if ($('tipo').value === 'outro' && $('descricao').value.trim().length < 10) marcar('descricao', 'Para o tipo "Outro", descreva o problema (mínimo de 10 caracteres).');
  return erros;
}
function mostrarResumoErros(erros) {
  const box = $('resumo-erros');
  box.innerHTML = `<strong>Corrija ${erros.length === 1 ? 'o item abaixo' : 'os itens abaixo'} antes de registrar:</strong><ul>` +
    erros.map(e => `<li><button type="button" class="link" data-foco="${e.id}">${esc(e.texto)}</button></li>`).join('') + '</ul>';
  box.classList.remove('oculto'); box.focus(); box.scrollIntoView({behavior: 'smooth', block: 'start'});
}

/* ===================== Registro ===================== */
async function registrar() {
  if (salvando) return;
  if (processandoFotos) { msg($('fotos-msg'), 'aviso', 'Aguarde o processamento das fotos.'); return; }
  msg($('msg-sucesso'), '', '');
  const erros = validar(); if (erros.length) { mostrarResumoErros(erros); return; }

  salvando = true; const btn = $('btn-enviar'); btn.disabled = true; btn.textContent = 'Enviando...';
  const agora = new Date(), manual = $('ajustar-data').checked;
  const loc = modoLoc === 'gps'
    ? {modo: gps.origem, lat: gps.lat, lon: gps.lon, precisao: gps.precisao, endereco: gps.endereco, rua: gps.rua, numero: '',
       bairro: $('gps-bairro').value.trim(), cidade: $('gps-cidade').value.trim(), referencia: $('gps-ref').value.trim()}
    : {modo: 'manual', lat: null, lon: null, precisao: null, endereco: '', rua: $('m-rua').value.trim(), numero: $('m-numero').value.trim(),
       bairro: $('m-bairro').value.trim(), cidade: $('m-cidade').value.trim(), referencia: $('m-ref').value.trim()};
  const reg = {
    id: gerarId(agora), data: (manual ? new Date($('data').value) : agora).toISOString(), dataAjustada: manual,
    criadoEm: agora.toISOString(), localizacao: loc, tipo: $('tipo').value, gravidade: $('gravidade').value,
    descricao: $('descricao').value.trim(), fotos: fotos.map(f => f.blob), enviado: false, erroEnvio: ''
  };
  try {
    await FILA.salvar(reg);           // 1) garante no aparelho
    limparFormulario();
    let enviado = false;
    if (SB.configurado() && navigator.onLine) {
      try { await enviarRemoto(reg); await marcarEnviado(reg); enviado = true; }
      catch (e) { reg.erroEnvio = e.message; await FILA.salvar(reg); }
    }
    msg($('msg-sucesso'), enviado ? 'ok' : 'aviso', enviado
      ? `<strong>Ocorrência enviada.</strong> Protocolo: <strong>${reg.id}</strong>. Anote o número para acompanhar.`
      : `<strong>Ocorrência salva no aparelho</strong> (protocolo <strong>${reg.id}</strong>). ${SB.configurado() ? 'Ela será enviada automaticamente quando houver conexão.' : 'O envio ao órgão responsável ainda não foi configurado neste site.'}`);
    window.scrollTo({top: 0, behavior: 'smooth'});
  } catch (e) {
    msg($('msg-sucesso'), 'erro', 'Não foi possível salvar a ocorrência: ' + esc(e.message));
  } finally {
    salvando = false; btn.disabled = false; btn.textContent = 'Registrar ocorrência'; renderMinhas();
  }
}

// Envia fotos e dados ao Supabase. Repetir o envio é seguro: conflitos de protocolo contam como já enviado.
async function enviarRemoto(r) {
  const caminhos = [];
  for (let i = 0; i < (r.fotos || []).length; i++) {
    const caminho = `${r.id}/${i + 1}.jpg`;
    const resp = await SB.req(`/storage/v1/object/fotos/${caminho}`, {method: 'POST', headers: {'Content-Type': 'image/jpeg'}, body: r.fotos[i], timeout: 60000});
    if (!resp.ok) {
      const e = await erroDe(resp);
      if (!(resp.status === 409 || /duplicate|already exists/i.test(e))) throw new Error('foto ' + (i + 1) + ': ' + e);
    }
    caminhos.push(caminho);
  }
  const l = r.localizacao;
  const linha = {
    id: r.id, data: r.data, data_ajustada: !!r.dataAjustada, tipo: r.tipo, gravidade: r.gravidade || '', descricao: r.descricao || '',
    modo_localizacao: l.modo, lat: l.lat, lon: l.lon, precisao_m: l.precisao, endereco_aproximado: (l.endereco || '').slice(0, 500),
    rua: l.rua || '', numero: l.numero || '', bairro: l.bairro || '', cidade: l.cidade || '', referencia: l.referencia || '', fotos: caminhos
  };
  const resp = await SB.req('/rest/v1/ocorrencias', {method: 'POST', headers: {'Content-Type': 'application/json', Prefer: 'return=minimal'}, body: JSON.stringify(linha)});
  if (!resp.ok && resp.status !== 409) throw new Error(await erroDe(resp));
}
async function marcarEnviado(r) {
  r.nFotos = (r.fotos || []).length; r.fotos = []; // libera espaço: as fotos já estão no servidor
  r.enviado = true; r.enviadoEm = new Date().toISOString(); r.erroEnvio = '';
  await FILA.salvar(r);
}

// Envia o que ficou na fila (ao abrir a página, ao voltar a conexão ou pelo botão)
async function sincronizar(avisar) {
  if (sincronizando || !SB.configurado()) return;
  if (!navigator.onLine) { if (avisar) msg($('minhas-msg'), 'aviso', 'Sem conexão no momento.'); return; }
  sincronizando = true;
  let ok = 0, falhas = 0;
  try {
    for (const r of (await FILA.todos()).filter(x => !x.enviado)) {
      try { await enviarRemoto(r); await marcarEnviado(r); ok++; }
      catch (e) { r.erroEnvio = e.message; await FILA.salvar(r); falhas++; }
    }
    if (avisar || ok) msg($('minhas-msg'), falhas ? 'aviso' : 'ok', falhas ? `${ok} enviada(s); ${falhas} ainda pendente(s).` : (ok ? `${ok} ocorrência(s) pendente(s) enviada(s).` : 'Nada pendente.'));
  } finally { sincronizando = false; renderMinhas(); }
}

async function renderMinhas() {
  let lista = [];
  try { lista = await FILA.todos(); } catch (_) {}
  lista.sort((a, b) => b.criadoEm.localeCompare(a.criadoEm));
  $('card-minhas').classList.toggle('oculto', !lista.length);
  $('btn-reenviar').classList.toggle('oculto', !lista.some(r => !r.enviado) || !SB.configurado());
  $('minhas').innerHTML = lista.slice(0, 30).map(r => `<li>
      <span><strong>${esc(r.id)}</strong><br>${fmtData(r.data)} · ${esc(TIPOS[r.tipo] || r.tipo)}</span>
      <span>${r.enviado ? '<span class="badge st-resolvido">enviada</span>'
        : `<span class="badge st-analise">pendente</span>${r.erroEnvio ? `<br><small title="${esc(r.erroEnvio)}">falhou: ${esc(r.erroEnvio.slice(0, 60))}</small>` : ''}`}</span>
    </li>`).join('');
}

function limparFormulario() {
  $('form').reset();
  gps = null; renderGPS(); msg($('gps-status'), '', ''); $('btn-gps').textContent = 'Capturar minha localização';
  fotos.forEach(f => URL.revokeObjectURL(f.url)); fotos = []; renderFotos(); msg($('fotos-msg'), '', '');
  $('bloco-data').classList.add('oculto'); $('descr-cont').textContent = '0'; $('descr-obr').classList.add('oculto');
  limparErros();
}

/* ===================== Inicialização ===================== */
(async function iniciar() {
  $('tipo').innerHTML += Object.entries(TIPOS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  $('gravidade').innerHTML = Object.entries(GRAVIDADE).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');

  if (!SB.configurado()) msg($('aviso-config'), 'aviso', 'Atenção: o envio ao banco central ainda não foi configurado (arquivo config.js). Os registros ficam salvos só neste aparelho.');
  try { await FILA.abrir(); }
  catch (_) { FILA.memoria = new Map(); msg($('aviso-config'), 'aviso', 'Este navegador não permite guardar dados no aparelho (modo anônimo?). Os registros são enviados na hora, mas se não houver internet serão perdidos ao fechar a página.'); }

  $('ajustar-data').onchange = e => {
    $('bloco-data').classList.toggle('oculto', !e.target.checked);
    if (e.target.checked) { $('data').value = paraInputLocal(new Date()); $('data').max = paraInputLocal(new Date()); }
  };
  $('modo-gps').onclick = () => definirModo('gps');
  $('modo-manual').onclick = () => definirModo('manual');
  $('btn-gps').onclick = capturarGPS;
  $('gps-ajuda-texto').innerHTML = instrucoesLocalizacao();
  mostrarAvisoApp(); verificarPermissao();
  document.addEventListener('click', async e => {
    if (!e.target.closest('[data-copiar-link]')) return;
    try { await navigator.clipboard.writeText(location.href); msg($('aviso-navegador'), 'ok', 'Link copiado. Abra o Chrome ou o Safari, cole na barra de endereço e acesse.'); }
    catch (_) { msg($('aviso-navegador'), 'info', 'Copie este endereço e abra no navegador: <strong>' + esc(location.href) + '</strong>'); }
  });
  document.addEventListener('click', e => { if (e.target.matches('[data-ir-manual]')) { definirModo('manual'); $('m-rua').focus(); } });
  $('btn-coord').onclick = usarCoordenadasColadas;
  $('coord-texto').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); usarCoordenadasColadas(); } };
  $('tipo').onchange = () => $('descr-obr').classList.toggle('oculto', $('tipo').value !== 'outro');
  $('descricao').oninput = () => { $('descr-cont').textContent = $('descricao').value.length; };
  $('btn-camera').onclick = () => $('in-camera').click();
  $('btn-galeria').onclick = () => $('in-galeria').click();
  ['in-camera', 'in-galeria'].forEach(id => $(id).onchange = e => { const l = [...e.target.files]; e.target.value = ''; if (l.length) adicionarFotos(l); });
  $('fotos-prev').onclick = e => { const b = e.target.closest('[data-remover]'); if (b) removerFoto(+b.dataset.remover); };
  $('btn-enviar').onclick = registrar;
  $('form').onsubmit = e => e.preventDefault();
  $('btn-limpar').onclick = () => { limparFormulario(); msg($('msg-sucesso'), '', ''); };
  $('resumo-erros').onclick = e => { const b = e.target.closest('[data-foco]'); if (b) { const el = $(b.dataset.foco); el.scrollIntoView({block: 'center'}); el.focus(); } };
  $('btn-reenviar').onclick = () => sincronizar(true);
  window.addEventListener('online', () => sincronizar(false));

  renderMinhas();
  sincronizar(false);
})();
