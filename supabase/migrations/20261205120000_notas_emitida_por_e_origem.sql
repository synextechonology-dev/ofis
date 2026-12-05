-- Quem emitiu cada nota (João, Yasmin ou Rafael) e por onde chegou o pedido (WhatsApp, e-mail, telefone...).
-- A pessoa escolhe no Lançar Nota; se o app não mandar, o banco usa quem está logado.
-- Notas lançadas antes desta migração ficam sem pessoa (null = "não informado"): não dá para saber quem emitiu.
-- Testar em transação com rollback antes de aplicar (ver CLAUDE.md).

-- 0) Backup
create schema if not exists backup;
create table if not exists backup.equipe_20261205 as table public.equipe;
create table if not exists backup.notas_fiscais_20261205 as table public.notas_fiscais;

-- 1) Nome curto de cada pessoa (aparece no Lançar Nota, nas listas e nos relatórios).
--    Membros já conseguem ler a tabela equipe (política equipe_ler); só administradores alteram.
alter table public.equipe add column if not exists nome text;
alter table public.equipe drop constraint if exists equipe_nome_tamanho;
alter table public.equipe add constraint equipe_nome_tamanho
  check (nome is null or char_length(trim(nome)) between 1 and 40);

update public.equipe e
   set nome = coalesce(nullif(trim(u.raw_user_meta_data->>'name'), ''), split_part(u.email, '@', 1))
  from auth.users u
 where u.id = e.user_id and e.nome is null;

-- 2) Coluna na nota. Só aceita alguém da equipe.
alter table public.notas_fiscais
  add column if not exists emitida_por uuid references public.equipe(user_id) on delete set null;
create index if not exists notas_fiscais_emitida_por on public.notas_fiscais (emitida_por, data_emissao);

-- 3) Padrão: quem está logado, quando o app não informar
create or replace function privado.definir_emitida_por()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.emitida_por is null then
    new.emitida_por := (select e.user_id from public.equipe e where e.user_id = auth.uid() and e.ativo);
  end if;
  return new;
end $$;
revoke all on function privado.definir_emitida_por() from public, anon, authenticated;

drop trigger if exists trg_definir_emitida_por on public.notas_fiscais;
create trigger trg_definir_emitida_por
  before insert on public.notas_fiscais
  for each row execute function privado.definir_emitida_por();

-- 4) Tela /equipe passa a mostrar o nome curto da equipe (antes vinha só do cadastro de login)
create or replace function public.listar_equipe()
returns table (
  user_id uuid,
  email text,
  nome text,
  papel text,
  ativo boolean,
  criado_em timestamptz,
  ultimo_acesso timestamptz
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not privado.is_admin() then
    raise exception 'Só administradores podem ver e alterar a equipe.' using errcode = '42501';
  end if;
  return query
    select e.user_id, u.email::text,
           coalesce(nullif(trim(e.nome), ''), nullif(trim(u.raw_user_meta_data->>'name'), '')),
           e.papel, e.ativo, e.criado_em, u.last_sign_in_at
    from public.equipe e
    join auth.users u on u.id = e.user_id
    order by e.ativo desc, (e.papel = 'admin') desc, u.email;
end $$;
revoke all on function public.listar_equipe() from public, anon;
grant execute on function public.listar_equipe() to authenticated;

-- 5) Por onde chegou o pedido de emissão (medição de canais; opcional)
alter table public.notas_fiscais add column if not exists origem_pedido text;
alter table public.notas_fiscais drop constraint if exists notas_origem_pedido_valida;
alter table public.notas_fiscais add constraint notas_origem_pedido_valida
  check (origem_pedido is null or origem_pedido in ('whatsapp','email','telefone','presencial','recorrente'));
