# Ocorrências em Vias Públicas

Sistema web para cidadãos registrarem buracos, crateras e outros problemas em ruas e rodovias, com relatórios restritos para gestores.

* **Registro público:** https://dracss.github.io/ocorrencias/ (`index.html`)
* **Relatórios restritos:** https://dracss.github.io/ocorrencias/gestor.html (login de gestor)

## Como funciona

O cidadão preenche data, localização (GPS, coordenadas coladas ou endereço), tipo, risco, descrição e até 3 fotos. O registro é guardado primeiro no aparelho e enviado ao banco central (Supabase). Sem internet, fica na fila e é enviado quando a conexão voltar.

O gestor entra com e-mail e senha e vê todas as ocorrências, com filtros por período, cidade, bairro, tipo, status, risco, fotos e origem da localização. Pode mudar o status (fica registrado no histórico, com quem alterou), ver as fotos, excluir e exportar em CSV, GeoJSON (QGIS, Google My Maps) ou imprimir/PDF.

As regras de acesso ficam no banco, não na página: o público só consegue inserir ocorrências e enviar fotos; ler, alterar e excluir exige login de um usuário cadastrado na tabela `gestores`.

## Configuração (uma vez)

1. Crie uma conta gratuita em https://supabase.com e um projeto novo (região São Paulo, se disponível).
2. No painel do projeto, abra **SQL Editor**, cole todo o conteúdo de `setup.sql` e clique em **Run**.
3. Em **Authentication > Sign In / Providers**, desative **Allow new users to sign up** (só o administrador cria gestores).
4. Em **Project Settings > API Keys** (ou botão **Connect**), copie a **Project URL** e a chave **publishable** (ou a antiga **anon**). Preencha o arquivo `config.js`. Nunca use a chave secreta (secret / service_role).
5. Cadastre cada gestor: **Authentication > Users > Add user > Create new user** (marque *Auto Confirm User*) e depois rode no SQL Editor:

   ```sql
   insert into public.gestores (user_id, nome)
   select id, 'Nome do Gestor' from auth.users where email = 'gestor@exemplo.com';
   ```

6. Em **Settings > Pages** deste repositório, publique a branch `main`, pasta `/ (root)`.

## Arquivos

| Arquivo | Função |
|---|---|
| `index.html`, `registro.js` | Formulário público e fila de envio |
| `gestor.html`, `gestor.js` | Login e relatórios do gestor |
| `comum.js` | Rótulos, utilitários e cliente REST do Supabase (sem bibliotecas externas) |
| `estilo.css` | Estilos das duas páginas |
| `config.js` | URL e chave pública do Supabase |
| `setup.sql` | Tabelas, regras de acesso (RLS), gatilhos e bucket de fotos |

## Limites conhecidos

* O plano gratuito do Supabase tem 500 MB de banco e 1 GB de arquivos (cerca de 4 mil ocorrências com 3 fotos). Projetos gratuitos sem uso por 7 dias são pausados; basta reativar no painel.
* Como o envio é público, alguém pode mandar registros falsos ou em massa. Se acontecer, dá para adicionar um CAPTCHA (Cloudflare Turnstile) ou limitar envios por IP numa Edge Function.
* A área do gestor carrega todos os registros de uma vez; até algumas dezenas de milhares funciona bem.
