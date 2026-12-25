-- =====================================================================
-- Ocorrências em Vias Públicas: estrutura do banco no Supabase
-- Cole tudo no SQL Editor do projeto e clique em Run.
-- Pode ser executado de novo sem perder dados.
--
-- Regras de acesso:
--   * Público (sem login): só INSERE ocorrências e envia fotos. Não lê nada.
--   * Gestor (usuário com login cadastrado na tabela gestores): lê,
--     altera o status, exclui e vê as fotos.
-- =====================================================================

-- ---------- Tabela principal ----------
create table if not exists public.ocorrencias (
  id                  text primary key check (id ~ '^OC-[0-9]{8}-[A-Z0-9]{6}$'),
  data                timestamptz not null,
  data_ajustada       boolean not null default false,
  criado_em           timestamptz not null default now(),
  atualizado_em       timestamptz not null default now(),
  tipo                text not null check (tipo in ('buraco','cratera','afundamento','rachadura','sinalizacao','bueiro','erosao','drenagem','outro')),
  gravidade           text not null default '' check (gravidade in ('','baixa','media','alta')),
  descricao           text not null default '' check (char_length(descricao) <= 1000),
  modo_localizacao    text not null check (modo_localizacao in ('gps','coladas','manual')),
  lat                 double precision check (lat between -90 and 90),
  lon                 double precision check (lon between -180 and 180),
  precisao_m          integer,
  endereco_aproximado text not null default '' check (char_length(endereco_aproximado) <= 500),
  rua                 text not null default '' check (char_length(rua) <= 200),
  numero              text not null default '' check (char_length(numero) <= 30),
  bairro              text not null default '' check (char_length(bairro) <= 120),
  cidade              text not null default '' check (char_length(cidade) <= 120),
  referencia          text not null default '' check (char_length(referencia) <= 300),
  fotos               text[] not null default '{}' check (cardinality(fotos) <= 3),
  status              text not null default 'aberto' check (status in ('aberto','analise','resolvido')),
  historico           jsonb not null default '[]'::jsonb,
  -- exige coordenadas no GPS e endereço no modo manual
  constraint localizacao_valida check (
    (modo_localizacao in ('gps','coladas') and lat is not null and lon is not null)
    or (modo_localizacao = 'manual' and char_length(rua) >= 3 and bairro <> '' and cidade <> '')
  )
);

create index if not exists ocorrencias_data_idx   on public.ocorrencias (data desc);
create index if not exists ocorrencias_cidade_idx on public.ocorrencias (cidade, bairro);
create index if not exists ocorrencias_status_idx on public.ocorrencias (status);

-- ---------- Gestores autorizados ----------
create table if not exists public.gestores (
  user_id uuid primary key references auth.users (id) on delete cascade,
  nome    text not null default '',
  criado_em timestamptz not null default now()
);

-- Função usada nas políticas: o usuário logado é gestor?
-- Fica no esquema "privado", que não é exposto pela API.
create schema if not exists privado;
revoke all on schema privado from public, anon;
grant usage on schema privado to authenticated;

create or replace function privado.is_gestor()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.gestores where user_id = auth.uid());
$$;
revoke execute on function privado.is_gestor() from public, anon;
grant execute on function privado.is_gestor() to authenticated;

-- ---------- Gatilhos: o servidor decide datas, status inicial e histórico ----------
create or replace function public.ocorrencia_antes_inserir()
returns trigger language plpgsql set search_path = public as $$
begin
  new.criado_em     := now();
  new.atualizado_em := now();
  new.status        := 'aberto';
  new.historico     := jsonb_build_array(jsonb_build_object('status', 'aberto', 'em', now(), 'obs', 'Registro criado'));
  if new.data > now() + interval '10 minutes' then new.data := now(); end if;
  return new;
end $$;

create or replace function public.ocorrencia_antes_atualizar()
returns trigger language plpgsql set search_path = public as $$
begin
  -- campos que não podem ser alterados depois do registro
  new.id := old.id; new.criado_em := old.criado_em;
  new.atualizado_em := now();
  if new.status is distinct from old.status then
    new.historico := coalesce(old.historico, '[]'::jsonb) || jsonb_build_object(
      'status', new.status, 'em', now(), 'de', old.status,
      'por', coalesce(auth.jwt() ->> 'email', ''));
  else
    new.historico := old.historico;
  end if;
  return new;
end $$;

drop trigger if exists trg_ocorrencia_inserir on public.ocorrencias;
create trigger trg_ocorrencia_inserir before insert on public.ocorrencias
  for each row execute function public.ocorrencia_antes_inserir();

drop trigger if exists trg_ocorrencia_atualizar on public.ocorrencias;
create trigger trg_ocorrencia_atualizar before update on public.ocorrencias
  for each row execute function public.ocorrencia_antes_atualizar();

-- ---------- Segurança por linha (RLS) ----------
alter table public.ocorrencias enable row level security;
alter table public.gestores    enable row level security;

drop policy if exists ocorrencias_insert_publico on public.ocorrencias;
create policy ocorrencias_insert_publico on public.ocorrencias
  for insert to anon, authenticated with check (true);

drop policy if exists ocorrencias_select_gestor on public.ocorrencias;
create policy ocorrencias_select_gestor on public.ocorrencias
  for select to authenticated using ((select privado.is_gestor()));

drop policy if exists ocorrencias_update_gestor on public.ocorrencias;
create policy ocorrencias_update_gestor on public.ocorrencias
  for update to authenticated using ((select privado.is_gestor())) with check ((select privado.is_gestor()));

drop policy if exists ocorrencias_delete_gestor on public.ocorrencias;
create policy ocorrencias_delete_gestor on public.ocorrencias
  for delete to authenticated using ((select privado.is_gestor()));

drop policy if exists gestores_ve_proprio on public.gestores;
create policy gestores_ve_proprio on public.gestores
  for select to authenticated using (user_id = (select auth.uid()));

-- Permissões explícitas (o público não recebe SELECT)
revoke all on public.ocorrencias from anon, authenticated;
grant insert on public.ocorrencias to anon, authenticated;
grant select, update, delete on public.ocorrencias to authenticated;
revoke all on public.gestores from anon, authenticated;
grant select on public.gestores to authenticated;

-- ---------- Fotos (bucket privado, só JPEG até 3 MB) ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('fotos', 'fotos', false, 3145728, array['image/jpeg'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists fotos_insert_publico on storage.objects;
create policy fotos_insert_publico on storage.objects
  for insert to anon, authenticated
  with check (bucket_id = 'fotos' and name ~ '^OC-[0-9]{8}-[A-Z0-9]{6}/[1-3]\.jpg$');

drop policy if exists fotos_select_gestor on storage.objects;
create policy fotos_select_gestor on storage.objects
  for select to authenticated using (bucket_id = 'fotos' and (select privado.is_gestor()));

drop policy if exists fotos_delete_gestor on storage.objects;
create policy fotos_delete_gestor on storage.objects
  for delete to authenticated using (bucket_id = 'fotos' and (select privado.is_gestor()));

-- =====================================================================
-- CADASTRAR UM GESTOR (repita para cada pessoa)
-- 1) Authentication > Users > Add user > Create new user
--    (informe e-mail e senha e marque "Auto Confirm User").
-- 2) Troque o e-mail e o nome abaixo e execute só estas linhas:
--
-- insert into public.gestores (user_id, nome)
-- select id, 'Nome do Gestor' from auth.users where email = 'gestor@exemplo.com'
-- on conflict (user_id) do update set nome = excluded.nome;
--
-- REMOVER UM GESTOR:
-- delete from public.gestores where user_id = (select id from auth.users where email = 'gestor@exemplo.com');
-- =====================================================================
