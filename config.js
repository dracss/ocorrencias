// Configuração do banco (Supabase).
// Preencha com os dados de Project Settings > API (ou "Connect" no painel do projeto).
// A chave pública (publishable ou anon) pode ficar visível no site: o que ela
// permite fazer é limitado pelas regras do setup.sql (o público só envia ocorrências).
// NUNCA coloque aqui a chave secreta (secret / service_role).
window.CONFIG_OCORRENCIAS = {
  SUPABASE_URL: '',            // ex.: 'https://abcdefghijkl.supabase.co'
  SUPABASE_CHAVE_PUBLICA: ''   // ex.: 'sb_publishable_...' ou a chave anon 'eyJ...'
};
