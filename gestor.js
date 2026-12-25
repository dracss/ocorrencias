'use strict';
/* Área restrita: login no Supabase Auth, leitura das ocorrências (permitida só a gestores
   pelas regras do banco), filtros, totais, mudança de status e exportações. */

/* ===================== Sessão ===================== */
const CHAVE_SESSAO = 'ocorrencias_sessao_gestor';
let sessao = null;   // {access_token, refresh_token, expires_at, email, user_id, nome}

function lerSessao() { try { return JSON.parse(sessionStorage.getItem(CHAVE_SESSAO) || 'null'); } catch (_) { return null; } }
function gravarSessao(s) { sessao = s; try { s ? sessionStorage.setItem(CHAVE_SESSAO, JSON.stringify(s)) : sessionStorage.removeItem(CHAVE_SESSAO); } catch (_) {} }
function deResposta(j, extra = {}) {
  return {access_token: j.access_token, refresh_token: j.refresh_token,
          expires_at: j.expires_at || Math.floor(Date.now() / 1000) + (j.expires_in || 3600),
          email: (j.user && j.user.email) || extra.email || '', user_id: (j.user && j.user.id) || extra.user_id || '', nome: extra.nome || ''};
}

async function entrar() {
  const email = $('l-email').value.trim(), senha = $('l-senha').value;
  if (!email || !senha) { msg($('login-msg'), 'erro', 'Informe e-mail e senha.'); return; }
  const btn = $('btn-entrar'); btn.disabled = true; btn.textContent = 'Entrando...';
  try {
    const r = await SB.req('/auth/v1/token?grant_type=password', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({email, password: senha})});
    if (!r.ok) { msg($('login-msg'), 'erro', r.status === 400 ? 'E-mail ou senha incorretos.' : 'Falha no login: ' + esc(await erroDe(r))); return; }
    const s = deResposta(await r.json());
    // confirma que o usuário está cadastrado como gestor
    const g = await SB.req(`/rest/v1/gestores?select=nome&user_id=eq.${encodeURIComponent(s.user_id)}`, {token: s.access_token});
    const lista = g.ok ? await g.json() : [];
    if (!lista.length) {
      await SB.req('/auth/v1/logout', {method: 'POST', token: s.access_token}).catch(() => {});
      msg($('login-msg'), 'erro', 'Este usuário não está autorizado como gestor. Peça ao administrador para cadastrá-lo.'); return;
    }
    s.nome = lista[0].nome || '';
    gravarSessao(s); $('l-senha').value = ''; msg($('login-msg'), '', '');
    abrirRelatorios();
  } catch (e) { msg($('login-msg'), 'erro', esc(e.message)); }
  finally { btn.disabled = false; btn.textContent = 'Entrar'; }
}

async function renovarSeNecessario(forcar) {
  if (!sessao) throw new Error('sessão encerrada');
  if (!forcar && sessao.expires_at - 60 > Date.now() / 1000) return;
  const r = await SB.req('/auth/v1/token?grant_type=refresh_token', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({refresh_token: sessao.refresh_token})});
  if (!r.ok) { sair(true); throw new Error('sessão expirada'); }
  gravarSessao(deResposta(await r.json(), sessao));
}

// Requisição autenticada: renova o token e repete uma vez se receber 401
async function api(caminho, opcoes = {}) {
  await renovarSeNecessario(false);
  let r = await SB.req(caminho, {...opcoes, token: sessao.access_token});
  if (r.status === 401) { await renovarSeNecessario(true); r = await SB.req(caminho, {...opcoes, token: sessao.access_token}); }
  return r;
}

function sair(expirou) {
  if (sessao) SB.req('/auth/v1/logout', {method: 'POST', token: sessao.access_token}).catch(() => {});
  gravarSessao(null); cache = [];
  $('tela-relatorios').classList.add('oculto'); $('tela-login').classList.remove('oculto');
  msg($('login-msg'), expirou ? 'aviso' : 'info', expirou ? 'Sua sessão expirou. Entre novamente.' : 'Você saiu.');
}

/* ===================== Dados ===================== */
let cache = [];
let ordem = {campo: 'data', dir: 'desc'};

function abrirRelatorios() {
  $('tela-login').classList.add('oculto'); $('tela-relatorios').classList.remove('oculto');
  $('quem').innerHTML = `Conectado como <strong>${esc(sessao.nome || sessao.email)}</strong>${sessao.nome ? ` (${esc(sessao.email)})` : ''}`;
  carregar();
}

async function carregar() {
  const area = $('tela-relatorios'); area.classList.add('carregando');
  msg($('rel-msg'), 'info', 'Carregando ocorrências...');
  try {
    const todos = []; const LOTE = 1000;
    for (let ini = 0; ; ini += LOTE) {
      const r = await api(`/rest/v1/ocorrencias?select=*&order=data.desc&limit=${LOTE}&offset=${ini}`);
      if (!r.ok) throw new Error(await erroDe(r));
      const parte = await r.json(); todos.push(...parte);
      if (parte.length < LOTE) break;
    }
    cache = todos;
    popularLocais(); renderRelatorio();
    msg($('rel-msg'), 'ok', `${cache.length} ocorrência(s) carregada(s) em ${new Date().toLocaleTimeString('pt-BR')}.`);
  } catch (e) {
    if (sessao) msg($('rel-msg'), 'erro', 'Não foi possível carregar: ' + esc(e.message));
  } finally { area.classList.remove('carregando'); }
}

/* ===================== Cidades e bairros ===================== */
const chaveCidade = r => norm(r.cidade) || '__sem';
const chaveBairro = r => chaveCidade(r) + '|' + (norm(r.bairro) || '__sem');
let rotulosCidade = new Map(), rotulosBairro = new Map();

// Monta as listas sem duplicar grafias com acento ou maiúsculas diferentes
function popularLocais() {
  // para cada local, usa a grafia mais frequente (empate: a que começa com maiúscula)
  const escolher = (contagem, vazio) => {
    const m = new Map();
    contagem.forEach((variantes, k) => {
      const melhor = [...variantes.entries()].sort((a, b) => b[1] - a[1] || (/^\p{Lu}/u.test(b[0]) - /^\p{Lu}/u.test(a[0])))[0][0];
      m.set(k, melhor || vazio);
    });
    return m;
  };
  const cc = new Map(), cb = new Map();
  const somar = (mapa, k, v) => { if (!mapa.has(k)) mapa.set(k, new Map()); const x = mapa.get(k); x.set(v, (x.get(v) || 0) + 1); };
  cache.forEach(r => { somar(cc, chaveCidade(r), String(r.cidade || '').trim().replace(/\s+/g, ' ')); somar(cb, chaveBairro(r), String(r.bairro || '').trim().replace(/\s+/g, ' ')); });
  rotulosCidade = escolher(cc, '(sem cidade)'); rotulosBairro = escolher(cb, '(sem bairro)');
  const sel = $('f-cidade'), atual = sel.value;
  sel.innerHTML = '<option value="">Todas</option>' + [...rotulosCidade.entries()].sort((a, b) => a[1].localeCompare(b[1], 'pt-BR'))
    .map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join('');
  if (rotulosCidade.has(atual)) sel.value = atual;
  popularBairros();
}
function popularBairros() {
  const cidade = $('f-cidade').value, sel = $('f-bairro'), atual = sel.value;
  const ops = [...rotulosBairro.entries()].filter(([k]) => !cidade || k.startsWith(cidade + '|'))
    .map(([k, v]) => [k, cidade ? v : `${v} (${rotulosCidade.get(k.split('|')[0])})`])
    .sort((a, b) => a[1].localeCompare(b[1], 'pt-BR'));
  sel.innerHTML = '<option value="">Todos</option>' + ops.map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join('');
  if (ops.some(([k]) => k === atual)) sel.value = atual;
}

/* ===================== Filtros e ordenação ===================== */
function filtrados() {
  const de = $('f-de').value, ate = $('f-ate').value;
  const dDe = de ? new Date(de + 'T00:00:00') : null, dAte = ate ? new Date(ate + 'T23:59:59.999') : null;
  const f = {cidade: $('f-cidade').value, bairro: $('f-bairro').value, tipo: $('f-tipo').value, status: $('f-status').value,
             grav: $('f-gravidade').value, fotos: $('f-fotos').value, modo: $('f-modo').value, busca: norm($('f-busca').value)};
  const lista = cache.filter(r => {
    const d = new Date(r.data);
    if (dDe && d < dDe) return false;
    if (dAte && d > dAte) return false;
    if (f.cidade && chaveCidade(r) !== f.cidade) return false;
    if (f.bairro && chaveBairro(r) !== f.bairro) return false;
    if (f.tipo && r.tipo !== f.tipo) return false;
    if (f.status && r.status !== f.status) return false;
    if (f.grav !== '*' && (r.gravidade || '') !== f.grav) return false;
    if (f.fotos === 'com' && !(r.fotos || []).length) return false;
    if (f.fotos === 'sem' && (r.fotos || []).length) return false;
    if (f.modo && r.modo_localizacao !== f.modo) return false;
    if (f.busca && !norm([r.id, r.descricao, r.rua, r.referencia, r.endereco_aproximado].join(' ')).includes(f.busca)) return false;
    return true;
  });
  const chave = {
    id: r => r.id, data: r => r.data, tipo: r => TIPOS[r.tipo] || r.tipo,
    bairro: r => norm(r.bairro) || '\uffff', cidade: r => norm(r.cidade) || '\uffff', status: r => ORDEM_STATUS[r.status] ?? 9
  }[ordem.campo];
  const s = ordem.dir === 'asc' ? 1 : -1;
  return lista.sort((a, b) => { const x = chave(a), y = chave(b); return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y), 'pt-BR')) * s; });
}

function localTexto(r) {
  const rua = [r.rua, r.numero].filter(Boolean).join(', ');
  return (rua || r.endereco_aproximado || (temCoord(r.lat, r.lon) ? `${r.lat.toFixed(5)}, ${r.lon.toFixed(5)}` : '')) + (r.referencia ? ` (ref.: ${r.referencia})` : '');
}

/* ===================== Tabela e totais ===================== */
function renderRelatorio() {
  const lista = filtrados();
  const cont = {aberto: 0, analise: 0, resolvido: 0}; let alto = 0;
  lista.forEach(r => { if (cont[r.status] !== undefined) cont[r.status]++; if (r.gravidade === 'alta') alto++; });
  $('resumo').innerHTML = `<div><b>${lista.length}</b>registros${lista.length !== cache.length ? ` (de ${cache.length})` : ''}</div>` +
    Object.keys(STATUS).map(k => `<div><b>${cont[k]}</b>${STATUS[k].toLowerCase()}</div>`).join('') + `<div><b>${alto}</b>risco alto</div>`;

  $('tbody').innerHTML = lista.length ? lista.map(r => {
    const id = esc(r.id);
    const opts = Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === r.status ? 'selected' : ''}>${v}</option>`).join('');
    return `<tr>
      <td><button type="button" class="link" data-ver="${id}">${id}</button></td>
      <td style="white-space:nowrap">${fmtData(r.data)}</td>
      <td>${esc(TIPOS[r.tipo] || r.tipo)}${r.gravidade === 'alta' ? ' <span class="badge st-aberto">risco alto</span>' : ''}</td>
      <td>${esc(localTexto(r))}</td>
      <td>${esc(r.bairro || '-')}</td>
      <td>${esc(r.cidade || '-')}</td>
      <td><select data-status="${id}" class="st-${esc(r.status)}" aria-label="Status do protocolo ${id}">${opts}</select><span class="status-txt">${esc(STATUS[r.status] || r.status)}</span></td>
      <td>${(r.fotos || []).length}</td>
      <td>${temCoord(r.lat, r.lon) ? `<a href="${linkMapa(r.lat, r.lon)}" target="_blank" rel="noopener">${r.lat.toFixed(5)}, ${r.lon.toFixed(5)}</a>` : '-'}</td>
      <td class="nao-imprimir" style="white-space:nowrap"><button type="button" class="btn peq sec" data-ver="${id}">Ver</button> <button type="button" class="btn peq perigo" data-excluir="${id}">Excluir</button></td>
    </tr>`;
  }).join('') : `<tr><td colspan="10" class="vazio">${cache.length ? 'Nenhum registro corresponde aos filtros.' : 'Ainda não há ocorrências registradas.'}</td></tr>`;

  document.querySelectorAll('th.ord').forEach(th => { th.classList.remove('asc', 'desc'); if (th.dataset.ord === ordem.campo) th.classList.add(ordem.dir); });
  renderTotais(lista);
}

function tabelaTotais(mapa, total) {
  const itens = [...mapa.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'pt-BR'));
  if (!itens.length) return '<p class="vazio">Sem dados.</p>';
  const max = itens[0][1];
  return `<table><thead><tr><th>Item</th><th>Qtd.</th><th>%</th><th style="width:35%"></th></tr></thead><tbody>` +
    itens.map(([n, q]) => `<tr><td>${esc(n)}</td><td>${q}</td><td>${(100 * q / total).toFixed(1).replace('.', ',')}</td><td><div class="barra" style="width:${100 * q / max}%"></div></td></tr>`).join('') +
    `<tr><th>Total</th><th>${total}</th><th>100</th><th></th></tr></tbody></table>`;
}
function renderTotais(lista) {
  const conta = (fn) => { const m = new Map(); lista.forEach(r => { const k = fn(r); m.set(k, (m.get(k) || 0) + 1); }); return m; };
  const cidadeSel = $('f-cidade').value;
  $('tot-tipo').innerHTML = tabelaTotais(conta(r => TIPOS[r.tipo] || r.tipo), lista.length);
  $('tot-status').innerHTML = tabelaTotais(conta(r => STATUS[r.status] || r.status), lista.length);
  $('tot-cidade').innerHTML = tabelaTotais(conta(r => rotulosCidade.get(chaveCidade(r))), lista.length);
  $('tot-bairro').innerHTML = tabelaTotais(conta(r => rotulosBairro.get(chaveBairro(r)) + (cidadeSel ? '' : ` (${rotulosCidade.get(chaveCidade(r))})`)), lista.length);
}

/* ===================== Ações ===================== */
async function mudarStatus(id, novo, sel) {
  sel.disabled = true;
  try {
    const r = await api(`/rest/v1/ocorrencias?id=eq.${encodeURIComponent(id)}`, {method: 'PATCH', headers: {'Content-Type': 'application/json', Prefer: 'return=representation'}, body: JSON.stringify({status: novo})});
    if (!r.ok) throw new Error(await erroDe(r));
    const [atual] = await r.json();
    if (!atual) throw new Error('sem permissão para alterar este registro');
    cache = cache.map(x => x.id === id ? atual : x);
    msg($('rel-msg'), 'ok', `Status do protocolo ${esc(id)} alterado para "${STATUS[novo]}".`);
  } catch (e) { msg($('rel-msg'), 'erro', 'Não foi possível alterar o status: ' + esc(e.message)); }
  renderRelatorio();
}

async function excluir(id, btn) {
  // confirmação em dois toques no próprio botão
  if (!btn.dataset.confirmar) {
    btn.dataset.confirmar = '1'; btn.textContent = 'Confirmar exclusão';
    setTimeout(() => { if (btn.isConnected) { delete btn.dataset.confirmar; btn.textContent = 'Excluir'; } }, 4000);
    return;
  }
  const reg = cache.find(x => x.id === id);
  try {
    const r = await api(`/rest/v1/ocorrencias?id=eq.${encodeURIComponent(id)}`, {method: 'DELETE', headers: {Prefer: 'return=representation'}});
    if (!r.ok) throw new Error(await erroDe(r));
    if (!(await r.json()).length) throw new Error('sem permissão para excluir');
    if (reg && (reg.fotos || []).length)
      await api('/storage/v1/object/fotos', {method: 'DELETE', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({prefixes: reg.fotos})}).catch(() => {});
    cache = cache.filter(x => x.id !== id);
    popularLocais(); renderRelatorio();
    msg($('rel-msg'), 'ok', `Registro ${esc(id)} excluído.`);
  } catch (e) { msg($('rel-msg'), 'erro', 'Falha ao excluir: ' + esc(e.message)); }
}

/* ----- Detalhes com fotos (baixadas com o login do gestor) ----- */
let urlsDetalhe = [];
async function verDetalhes(id) {
  const r = cache.find(x => x.id === id); if (!r) return;
  const linha = (t, v) => v ? `<dt>${t}</dt><dd>${v}</dd>` : '';
  const hist = (r.historico || []).map(h => `${fmtData(h.em)}: ${esc(h.obs || (h.de ? `${STATUS[h.de] || h.de} → ${STATUS[h.status] || h.status}` : STATUS[h.status] || h.status))}${h.por ? ` (${esc(h.por)})` : ''}`).join('<br>');
  $('dlg-titulo').textContent = `Protocolo ${r.id}`;
  $('dlg-corpo').innerHTML = `<dl>
    ${linha('Data', fmtData(r.data) + (r.data_ajustada ? ' (informada pelo cidadão)' : ''))}
    ${linha('Recebido em', fmtData(r.criado_em))}
    ${linha('Tipo', esc(TIPOS[r.tipo] || r.tipo))}
    ${linha('Risco', esc(GRAVIDADE[r.gravidade || '']))}
    ${linha('Status', `<span class="badge st-${esc(r.status)}">${esc(STATUS[r.status] || r.status)}</span>`)}
    ${linha('Localização', esc(MODOS[r.modo_localizacao] || r.modo_localizacao))}
    ${linha('Endereço', esc([r.rua, r.numero].filter(Boolean).join(', ')))}
    ${linha('Bairro', esc(r.bairro))}
    ${linha('Cidade', esc(r.cidade))}
    ${linha('Referência', esc(r.referencia))}
    ${linha('Endereço aprox. (GPS)', esc(r.endereco_aproximado))}
    ${temCoord(r.lat, r.lon) ? linha('Coordenadas', `${r.lat.toFixed(6)}, ${r.lon.toFixed(6)}${r.precisao_m != null ? ` (± ${r.precisao_m} m)` : ''} <a href="${linkMapa(r.lat, r.lon)}" target="_blank" rel="noopener">abrir no mapa</a>`) : ''}
    ${linha('Descrição', esc(r.descricao).replace(/\n/g, '<br>'))}
    ${linha('Histórico', hist)}
  </dl><div id="dlg-fotos">${(r.fotos || []).length ? '<p>Carregando fotos...</p>' : '<p>Sem fotos.</p>'}</div>`;
  const d = $('dlg'); if (d.showModal) d.showModal(); else d.setAttribute('open', '');

  if ((r.fotos || []).length) {
    const partes = await Promise.all(r.fotos.map(async (caminho, i) => {
      try {
        const resp = await api(`/storage/v1/object/authenticated/fotos/${caminho}`);
        if (!resp.ok) throw new Error();
        const u = URL.createObjectURL(await resp.blob()); urlsDetalhe.push(u);
        return `<img src="${u}" alt="Foto ${i + 1} do protocolo ${esc(r.id)}">`;
      } catch (_) { return `<p class="msg aviso">Foto ${i + 1} indisponível.</p>`; }
    }));
    if ($('dlg').open) $('dlg-fotos').innerHTML = partes.join('');
  }
}

/* ----- Exportações ----- */
function csvCampo(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s) && isNaN(Number(s))) s = "'" + s; // evita fórmulas no Excel
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const nomeArquivo = ext => `ocorrencias_${hojeLocal()}.${ext}`;

function exportarCSV() {
  const lista = filtrados();
  if (!lista.length) { msg($('rel-msg'), 'aviso', 'Não há registros para exportar com os filtros atuais.'); return; }
  const cab = ['protocolo', 'data', 'data_informada_pelo_cidadao', 'tipo', 'risco', 'descricao', 'origem_localizacao', 'latitude', 'longitude', 'precisao_m',
               'rua', 'numero', 'bairro', 'cidade', 'referencia', 'endereco_aproximado', 'status', 'qtd_fotos', 'link_mapa', 'recebido_em', 'atualizado_em'];
  const linhas = lista.map(r => [r.id, fmtData(r.data), r.data_ajustada ? 'sim' : 'não', TIPOS[r.tipo] || r.tipo, GRAVIDADE[r.gravidade || ''], r.descricao,
    MODOS[r.modo_localizacao] || r.modo_localizacao, temCoord(r.lat, r.lon) ? r.lat.toFixed(6) : '', temCoord(r.lat, r.lon) ? r.lon.toFixed(6) : '', r.precisao_m ?? '',
    r.rua, r.numero, r.bairro, r.cidade, r.referencia, r.endereco_aproximado, STATUS[r.status] || r.status, (r.fotos || []).length,
    temCoord(r.lat, r.lon) ? linkMapa(r.lat, r.lon) : '', fmtData(r.criado_em), fmtData(r.atualizado_em)].map(csvCampo).join(';'));
  baixar(new Blob(['\ufeff' + [cab.join(';')].concat(linhas).join('\r\n')], {type: 'text/csv;charset=utf-8'}), nomeArquivo('csv'));
  msg($('rel-msg'), 'ok', `${lista.length} registro(s) exportado(s) em CSV.`);
}

// GeoJSON para abrir no QGIS, Google My Maps etc. (só registros com coordenadas)
function exportarGeoJSON() {
  const lista = filtrados().filter(r => temCoord(r.lat, r.lon));
  if (!lista.length) { msg($('rel-msg'), 'aviso', 'Nenhum registro filtrado tem coordenadas.'); return; }
  const fc = {type: 'FeatureCollection', features: lista.map(r => ({
    type: 'Feature', geometry: {type: 'Point', coordinates: [r.lon, r.lat]},
    properties: {protocolo: r.id, data: r.data, tipo: TIPOS[r.tipo] || r.tipo, risco: GRAVIDADE[r.gravidade || ''], status: STATUS[r.status] || r.status,
                 bairro: r.bairro, cidade: r.cidade, rua: r.rua, referencia: r.referencia, descricao: r.descricao, precisao_m: r.precisao_m, fotos: (r.fotos || []).length}
  }))};
  baixar(new Blob([JSON.stringify(fc)], {type: 'application/geo+json'}), nomeArquivo('geojson'));
  const sem = filtrados().length - lista.length;
  msg($('rel-msg'), 'ok', `${lista.length} ponto(s) exportado(s) em GeoJSON${sem ? `; ${sem} registro(s) sem coordenadas ficaram de fora` : ''}.`);
}

function descreverFiltros() {
  const p = [];
  if ($('f-de').value) p.push('de ' + $('f-de').value.split('-').reverse().join('/'));
  if ($('f-ate').value) p.push('até ' + $('f-ate').value.split('-').reverse().join('/'));
  [['f-cidade', 'cidade', ''], ['f-bairro', 'bairro', ''], ['f-tipo', 'tipo', ''], ['f-status', 'status', ''], ['f-gravidade', 'risco', '*'], ['f-fotos', 'fotos', ''], ['f-modo', 'localização', '']]
    .forEach(([id, n, vazio]) => { const s = $(id); if (s.value !== vazio) p.push(`${n}: ${s.options[s.selectedIndex].text}`); });
  if ($('f-busca').value.trim()) p.push(`busca: "${$('f-busca').value.trim()}"`);
  return p.length ? p.join('; ') : 'sem filtros';
}
function imprimir() {
  $('imp-info').textContent = `Gerado em ${new Date().toLocaleString('pt-BR')} por ${sessao.nome || sessao.email}. Filtros: ${descreverFiltros()}.`;
  window.print();
}

/* ===================== Inicialização ===================== */
(function iniciar() {
  const opcoes = obj => Object.entries(obj).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  $('f-tipo').innerHTML += opcoes(TIPOS);
  $('f-status').innerHTML += opcoes(STATUS);
  $('f-gravidade').innerHTML += opcoes(GRAVIDADE);
  $('f-modo').innerHTML += opcoes(MODOS);

  $('btn-entrar').onclick = entrar;
  ['l-email', 'l-senha'].forEach(id => $(id).onkeydown = e => { if (e.key === 'Enter') entrar(); });
  $('btn-sair').onclick = () => sair(false);
  $('btn-atualizar').onclick = carregar;

  $('f-cidade').onchange = () => { popularBairros(); renderRelatorio(); };
  ['f-de', 'f-ate', 'f-bairro', 'f-tipo', 'f-status', 'f-gravidade', 'f-fotos', 'f-modo'].forEach(id => $(id).onchange = renderRelatorio);
  $('f-busca').oninput = renderRelatorio;
  $('btn-limpar-filtros').onclick = () => {
    ['f-de', 'f-ate', 'f-cidade', 'f-tipo', 'f-status', 'f-fotos', 'f-modo', 'f-busca'].forEach(id => $(id).value = '');
    $('f-gravidade').value = '*'; popularBairros(); $('f-bairro').value = ''; renderRelatorio();
  };
  document.querySelectorAll('th.ord').forEach(th => th.onclick = () => {
    const c = th.dataset.ord; ordem = {campo: c, dir: ordem.campo === c && ordem.dir === 'asc' ? 'desc' : 'asc'}; renderRelatorio();
  });
  $('tbody').onclick = e => {
    const v = e.target.closest('[data-ver]'); if (v) return verDetalhes(v.dataset.ver);
    const x = e.target.closest('[data-excluir]'); if (x) return excluir(x.dataset.excluir, x);
  };
  $('tbody').onchange = e => { if (e.target.matches('[data-status]')) mudarStatus(e.target.dataset.status, e.target.value, e.target); };
  $('btn-csv').onclick = exportarCSV;
  $('btn-geojson').onclick = exportarGeoJSON;
  $('btn-imprimir').onclick = imprimir;
  $('dlg-fechar').onclick = () => { const d = $('dlg'); if (d.close) d.close(); else d.removeAttribute('open'); };
  $('dlg').addEventListener('close', () => { urlsDetalhe.forEach(u => URL.revokeObjectURL(u)); urlsDetalhe = []; });

  if (!SB.configurado()) {
    msg($('login-msg'), 'erro', 'O banco ainda não foi configurado: preencha o arquivo config.js com a URL e a chave pública do Supabase.');
    $('btn-entrar').disabled = true; return;
  }
  const s = lerSessao();
  if (s && s.access_token) { gravarSessao(s); abrirRelatorios(); }
})();
