-- Continuidad 2026→2027; sin modificar registros existentes.
BEGIN;
create or replace function public.kardex_excel_finalizar(
  p_anio integer,p_cargo text,p_fecha date,p_filas integer,p_grupos_por_codigo jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_count integer;
  v_old public.documentos%rowtype;
  v_new public.documentos%rowtype;
  v_facturas text;
  v_key text;
  v_user text;
begin
  if (select auth.uid()) is null or not private.kardex_has_access(true) then
    raise exception 'Acceso administrativo obligatorio' using errcode='42501';
  end if;
  if p_anio is null or p_anio not in (2026,2027) or p_cargo !~ '^[0-9]{3,7}$' or p_cargo::integer<942
    or p_fecha is null or extract(year from p_fecha)<>p_anio
    or p_filas<1 or p_filas>15000
    or jsonb_typeof(p_grupos_por_codigo)<>'object' then
    raise exception 'Cargo o entrada no válida' using errcode='22023';
  end if;
  select count(*),string_agg(code,',' order by code) into v_count,v_facturas
    from jsonb_object_keys(p_grupos_por_codigo) codes(code);
  if v_count<1 or v_count>p_filas or length(v_facturas)>400000 then
    raise exception 'Índice de códigos inválido' using errcode='22023';
  end if;
  if exists(select 1 from jsonb_each(p_grupos_por_codigo) item
    where item.key !~ '^[A-Z0-9]{3,150}$'
    or jsonb_typeof(item.value)<>'array'
    or jsonb_array_length(item.value)<1
    or jsonb_array_length(item.value)>20) then
    raise exception 'Grupos no válidos' using errcode='22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(1170196,2);
  if exists(select 1 from public.documentos d cross join lateral unnest(d.cargos) c(num)
    where d.anio_origen in (2026,2027) and d.anio_origen<>p_anio
      and case when num ~ '^[0-9]{1,7}$' then num::integer end=p_cargo::integer) then
    raise exception 'CARGO_YA_EXISTE_EN_OTRO_ANIO' using errcode='23505';
  end if;
  v_key='excel-drive|'||p_anio||'|'||p_cargo;
  select * into v_old from public.documentos
    where anio_origen=p_anio and p_cargo=any(cargos)
    limit 1 for update;
  if found then
    if v_old.clave_origen=v_key and v_old.cantidad_facturas=v_count
      and v_old.datos_origen->'grupos_por_codigo'=p_grupos_por_codigo then
      return jsonb_build_object('documento_id',v_old.id,'ya_registrado',true);
    end if;
    raise exception 'CARGO_YA_EXISTE_CON_OTRO_CONTENIDO' using errcode='23505';
  end if;
  if p_anio=2026 and exists(select 1 from public.documentos where anio_origen=2027) then
    raise exception 'YA_SE_INICIO_2027' using errcode='22023';
  end if;
  select u.email into v_user from auth.users u where u.id=(select auth.uid());
  insert into public.documentos(
    tipo_doc,periodo,ubicacion,cargos,usuario,hoja_origen,
    fecha_origen,anio_origen,clave_origen,datos_origen,facturas
  ) values (
    'Fact / GR / BV',p_fecha,'Santa Anita',array[p_cargo],
    coalesce(v_user,'Importación Excel Drive'),'CARGOS NUEVOS '||p_anio,
    p_fecha,p_anio,v_key,jsonb_build_object(
      'formato','drive-excel-dual-v2','filas_excel',p_filas,
      'grupos_por_codigo',p_grupos_por_codigo,
      'archivo_original','1E4wmCkdei32i6NEcLh4ztQaK8_fOz5u3',
      'archivo_depurado','16s2rreNgACVhPsckh8-vSFUwWMjcpvwr'
    ),v_facturas
  ) returning * into v_new;
  return jsonb_build_object('documento_id',v_new.id,'kardex',v_new.kardex,
    'ya_registrado',false,'facturas',v_new.cantidad_facturas);
end; $$;
revoke all on function public.kardex_excel_finalizar(integer,text,date,integer,jsonb) from public,anon;
grant execute on function public.kardex_excel_finalizar(integer,text,date,integer,jsonb) to authenticated;
create or replace function public.kardex_excel_estado()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_last integer;v_indexed jsonb;v_years jsonb;
begin
  if (select auth.uid()) is null or not private.kardex_has_access(true) then
    raise exception 'Acceso administrativo obligatorio' using errcode='42501';
  end if;
  select greatest(941,coalesce(max(num::integer),941)) into v_last
    from public.documentos d cross join lateral unnest(d.cargos) c(num)
    where d.anio_origen in (2026,2027) and num ~ '^[0-9]{1,7}$';
  select coalesce(jsonb_agg(distinct num::integer), '[]'::jsonb) into v_indexed
    from public.documentos d cross join lateral unnest(d.cargos) c(num)
    where d.anio_origen in (2026,2027) and num ~ '^[0-9]{1,7}$' and num::integer>=942;
  select coalesce(jsonb_object_agg(cargo,anio), '{}'::jsonb) into v_years
    from (select num::integer cargo, max(d.anio_origen) anio
      from public.documentos d cross join lateral unnest(d.cargos) c(num)
      where d.anio_origen in (2026,2027) and num ~ '^[0-9]{1,7}$' and num::integer>=942 group by num::integer) sub;
  return jsonb_build_object('indexedLastCargo',v_last,'indexedCargos',v_indexed,'indexedYears',v_years,'supportedYears',jsonb_build_array(2026,2027));
end;$$;
revoke all on function public.kardex_excel_estado() from public, anon;
grant execute on function public.kardex_excel_estado() to authenticated;

NOTIFY pgrst,'reload schema';
COMMIT;
