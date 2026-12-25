'use strict';
/* Código compartilhado entre a página pública (index.html) e a do gestor (gestor.html) */

/* ===================== Tabelas de rótulos ===================== */
const TIPOS = {
  buraco: 'Buraco', cratera: 'Cratera', afundamento: 'Asfalto afundado', rachadura: 'Rachadura / trinca',
  sinalizacao: 'Falta de sinalização', bueiro: 'Bueiro ou tampa danificada', erosao: 'Erosão / desmoronamento',
  drenagem: 'Drenagem / alagamento', outro: 'Outro'
};
const STATUS = {aberto: 'Aberto', analise: 'Em análise', resolvido: 'Resolvido'};
const ORDEM_STATUS = {aberto: 0, analise: 1, resolvido: 2};
const GRAVIDADE = {'': 'Não informado', baixa: 'Baixo', media: 'Médio', alta: 'Alto (risco imediato)'};
const MODOS = {gps: 'GPS', coladas: 'Coordenadas coladas', manual: 'Endereço digitado'};

/* ===================== Utilitários ===================== */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const norm = s => String(s || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
const pad = n => String(n).padStart(2, '0');
const paraInputLocal = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const hojeLocal = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const fmtData = iso => iso ? new Date(iso).toLocaleString('pt-BR', {dateStyle: 'short', timeStyle: 'short'}) : '';
const fmtTam = b => b >= 1048576 ? (b / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.round(b / 1024) + ' KB';
const linkMapa = (lat, lon) => `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`;
const temCoord = (lat, lon) => typeof lat === 'number' && typeof lon === 'number' && isFinite(lat) && isFinite(lon);

function msg(el, tipo, html) { if (el) el.innerHTML = html ? `<div class="msg ${tipo}">${html}</div>` : ''; }

function baixar(blob, nome) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = nome;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ===================== Cliente mínimo do Supabase (REST, sem bibliotecas) ===================== */
const SB = {
  url: String((window.CONFIG_OCORRENCIAS || {}).SUPABASE_URL || '').trim().replace(/\/+$/, ''),
  chave: String((window.CONFIG_OCORRENCIAS || {}).SUPABASE_CHAVE_PUBLICA || '').trim(),
  configurado() { return /^https:\/\/[^/]+$/.test(this.url) && this.chave.length > 20; },
  // A chave vai sempre em "apikey". Com usuário logado, o token dele vai em Authorization.
  // Chaves anon antigas (JWT "eyJ...") também precisam ir em Authorization.
  cab(token) {
    const h = {apikey: this.chave};
    if (token) h.Authorization = 'Bearer ' + token;
    else if (this.chave.startsWith('eyJ')) h.Authorization = 'Bearer ' + this.chave;
    return h;
  },
  async req(caminho, {method = 'GET', headers = {}, body, token, timeout = 30000} = {}) {
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), timeout);
    try {
      return await fetch(this.url + caminho, {method, headers: {...this.cab(token), ...headers}, body, signal: ctrl.signal});
    } catch (e) {
      throw new Error(e.name === 'AbortError' ? 'o servidor demorou demais para responder' : 'sem conexão com o servidor');
    } finally { clearTimeout(t); }
  }
};

// Extrai uma mensagem legível de uma resposta de erro do Supabase
async function erroDe(resp) {
  let t = ''; try { t = await resp.text(); } catch (_) {}
  let m = t;
  try { const j = JSON.parse(t); m = j.message || j.msg || j.error_description || j.error || t; } catch (_) {}
  return `${resp.status}${m ? ': ' + String(m).slice(0, 200) : ''}`;
}
