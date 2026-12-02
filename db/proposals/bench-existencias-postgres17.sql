-- Standalone PostgreSQL 17 benchmark. Synthetic data only. Never run on a deployed database.
\set ON_ERROR_STOP on
DO $$ BEGIN IF current_database() <> 'kardex_bench' OR EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='private') THEN RAISE EXCEPTION 'Requires fresh disposable kardex_bench database'; END IF; END $$;
CREATE SCHEMA private;
CREATE SCHEMA extensions;
CREATE EXTENSION unaccent WITH SCHEMA extensions;
CREATE EXTENSION pg_trgm WITH SCHEMA extensions;
SET search_path TO public,private,extensions;
CREATE OR REPLACE FUNCTION private.kardex_normalize(value text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
 select regexp_replace(lower(extensions.unaccent(coalesce(value,''))),'[^a-z0-9]','','g');
$function$
;
CREATE OR REPLACE FUNCTION private.kardex_invoice_normalize(value text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
 select regexp_replace(lower(extensions.unaccent(coalesce(value,''))),'[^a-z0-9,;\n]','','g');
$function$
;
CREATE OR REPLACE FUNCTION private.kardex_text_array(value text[])
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$ select coalesce(array_to_string(value,'|'),''); $function$
;
CREATE OR REPLACE FUNCTION private.req4_cargo(codigo text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case when trim(coalesce(codigo,'')) ~* '^(cargo[[:space:]-]+)?[0-9]{1,7}([[:space:]]*\(?[a-z]\)?)?(\.0+)?$'
    then regexp_replace(
      private.kardex_normalize(regexp_replace(trim(codigo),'(^cargo[[:space:]-]+|\.0+$)','','gi')),
      '^0+(?=[0-9])','') end;
$function$
;
CREATE OR REPLACE FUNCTION private.acond_clave(valor text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case when codigo ~ '^[A-Z]*[0-9]{5,35}$' then regexp_replace(codigo,'[^0-9]','','g') end
  from (select regexp_replace(upper(coalesce(valor,'')), '[[:space:]./_-]', '', 'g') codigo) c
$function$
;
CREATE OR REPLACE FUNCTION private.acond_cargo_clave(valor text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select private.req4_cargo(regexp_replace(btrim(valor),'^0+(?=[0-9])',''))
$function$
;
CREATE OR REPLACE FUNCTION private.acond_cargos_claves(valores text[])
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select coalesce(array_agg(distinct clave) filter(where clave is not null),'{}')
  from (select private.acond_cargo_clave(valor) clave from unnest(valores) valor) c
$function$
;

CREATE TABLE public.requerimientos(id uuid PRIMARY KEY, numero text NOT NULL);
CREATE TABLE public.documentos(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kardex text UNIQUE NOT NULL, fecha_registro date NOT NULL DEFAULT '2026-12-01',
 tipo_doc text NOT NULL DEFAULT 'Facturas-Guia', periodo date, ubicacion text DEFAULT 'Santa Anita', folios integer, cargos text[] NOT NULL DEFAULT '{}', caja_asignada uuid,
 f_envio date,sustento text NOT NULL DEFAULT '',usuario text NOT NULL DEFAULT 'PRUEBA',obs text NOT NULL DEFAULT '',facturas text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),clave_origen text UNIQUE,hoja_origen text NOT NULL DEFAULT '',
 fecha_origen date,anio_origen integer,estado_origen text NOT NULL DEFAULT '',importacion_id uuid,sustento_imagen text NOT NULL DEFAULT '',
 cantidad_facturas integer GENERATED ALWAYS AS (CASE WHEN facturas='' THEN 0 ELSE cardinality(regexp_split_to_array(facturas,'[,;\\n]+')) END) STORED,
 busqueda_facturas text GENERATED ALWAYS AS (private.kardex_invoice_normalize(facturas)) STORED,
 busqueda_meta text GENERATED ALWAYS AS (private.kardex_normalize(kardex||'|'||private.kardex_text_array(cargos)||'|'||tipo_doc||'|'||coalesce(ubicacion,'')||'|'||sustento||'|'||obs||'|'||usuario||'|'||hoja_origen)) STORED
);
CREATE TABLE public.im_envios_cargos(fuente_fila integer,codigo_cargo text,codigo_caja text,fecha_envio date,responsable text,PRIMARY KEY(fuente_fila,codigo_cargo));
CREATE TABLE public.im_envios_cargos_live(sheet_id text,sheet_row integer,codigo_cargo text,codigo_caja text,fecha_envio date,responsable_entrega text,responsable_preparacion text,clasificacion_caja text,updated_at timestamptz,PRIMARY KEY(sheet_id,sheet_row,codigo_cargo));
CREATE TABLE private.kardex_im_historical_audit(documento_id uuid,decision text,revoked_at timestamptz);
CREATE TABLE private.acond_movimientos(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),clave text,origen text,cargos text[],documentos_ids uuid[]);
CREATE INDEX documentos_busqueda_facturas_idx ON public.documentos USING gin(busqueda_facturas extensions.gin_trgm_ops);
CREATE INDEX documentos_busqueda_meta_idx ON public.documentos USING gin(busqueda_meta extensions.gin_trgm_ops);
CREATE INDEX documentos_caja_asignada_idx ON public.documentos(caja_asignada);
CREATE INDEX documentos_periodo_idx ON public.documentos(periodo);
CREATE INDEX documentos_anio_origen_idx ON public.documentos(anio_origen);
CREATE INDEX im_envios_codigo_idx ON public.im_envios_cargos(codigo_cargo);
CREATE INDEX im_envios_live_codigo_idx ON public.im_envios_cargos_live(codigo_cargo);
CREATE INDEX im_live_codigo_cargo_idx ON public.im_envios_cargos_live(codigo_cargo,updated_at DESC);
CREATE UNIQUE INDEX kardex_im_historical_audit_active ON private.kardex_im_historical_audit(documento_id) WHERE revoked_at IS NULL;
CREATE VIEW private.im_envios_confirmados AS  WITH normalized_unique AS (
         SELECT ltrim(upper(btrim(dc_1.cargo)), '0'::text) AS normalizado,
            min(upper(btrim(dc_1.cargo))) AS codigo_original
           FROM documentos d_1
             CROSS JOIN LATERAL unnest(d_1.cargos) dc_1(cargo)
          GROUP BY (ltrim(upper(btrim(dc_1.cargo)), '0'::text))
         HAVING count(DISTINCT d_1.id) = 1
        ), union_envios AS (
         SELECT h.codigo_cargo,
            h.codigo_caja,
            h.fecha_envio,
            h.responsable
           FROM im_envios_cargos h
        UNION ALL
         SELECT un.codigo_original AS codigo_cargo,
            l.codigo_caja,
            l.fecha_envio,
            COALESCE(NULLIF(btrim(l.responsable_entrega), ''::text), l.responsable_preparacion) AS responsable
           FROM im_envios_cargos_live l
             JOIN normalized_unique un ON un.normalizado = ltrim(upper(btrim(l.codigo_cargo)), '0'::text)
          WHERE l.fecha_envio IS NOT NULL AND NOT (EXISTS ( SELECT 1
                   FROM im_envios_cargos h
                  WHERE upper(btrim(h.codigo_cargo)) = un.codigo_original))
        ), origen_unico AS (
         SELECT upper(btrim(union_envios.codigo_cargo)) AS codigo,
            min(union_envios.codigo_caja) AS codigo_caja,
            min(union_envios.fecha_envio) AS fecha_envio,
            min(union_envios.responsable) AS responsable
           FROM union_envios
          GROUP BY (upper(btrim(union_envios.codigo_cargo)))
         HAVING count(DISTINCT ROW(union_envios.codigo_caja, union_envios.fecha_envio, union_envios.responsable)) = 1
        ), codigo_documento_unico AS (
         SELECT upper(btrim(dc_1.cargo)) AS codigo
           FROM documentos d_1
             CROSS JOIN LATERAL unnest(d_1.cargos) dc_1(cargo)
          GROUP BY (upper(btrim(dc_1.cargo)))
         HAVING count(DISTINCT d_1.id) = 1
        )
 SELECT d.id AS documento_id,
    min(o.codigo_caja) AS codigo_caja,
    min(o.fecha_envio) AS fecha_envio,
    min(o.responsable) AS responsable
   FROM documentos d
     CROSS JOIN LATERAL unnest(d.cargos) dc(cargo)
     JOIN codigo_documento_unico u ON u.codigo = upper(btrim(dc.cargo))
     JOIN origen_unico o ON o.codigo = u.codigo
  GROUP BY d.id, (cardinality(d.cargos))
 HAVING count(*) = cardinality(d.cargos) AND count(DISTINCT ROW(o.codigo_caja, o.fecha_envio, o.responsable)) = 1;
CREATE VIEW private.im_cajas_preparadas AS  WITH unique_cargo AS MATERIALIZED (
         SELECT ltrim(upper(btrim(c.cargo)), '0'::text) AS codigo,
            min(d_1.id::text)::uuid AS documento_id
           FROM documentos d_1
             CROSS JOIN LATERAL unnest(d_1.cargos) c(cargo)
          GROUP BY (ltrim(upper(btrim(c.cargo)), '0'::text))
         HAVING count(DISTINCT d_1.id) = 1
        ), matches AS MATERIALIZED (
         SELECT u.documento_id,
            l.codigo_caja,
            l.responsable_preparacion,
            ltrim(upper(btrim(l.codigo_cargo)), '0'::text) AS codigo
           FROM im_envios_cargos_live l
             JOIN unique_cargo u ON u.codigo = ltrim(upper(btrim(l.codigo_cargo)), '0'::text)
          WHERE l.fecha_envio IS NULL
        )
 SELECT d.id AS documento_id,
    min(m.codigo_caja) AS codigo_caja,
    min(m.responsable_preparacion) AS responsable
   FROM documentos d
     JOIN matches m ON m.documento_id = d.id
  WHERE d.anio_origen = ANY (ARRAY[2025, 2026])
  GROUP BY d.id, (cardinality(d.cargos))
 HAVING count(DISTINCT m.codigo) = cardinality(d.cargos) AND count(DISTINCT m.codigo_caja) = 1;
CREATE VIEW public.kardex_documentos_resumen AS  SELECT d.id,
    d.kardex,
    d.fecha_registro,
    d.tipo_doc,
    d.periodo,
    d.ubicacion,
    d.folios,
    d.cargos,
    d.caja_asignada,
    d.f_envio,
    d.sustento,
    d.usuario,
    d.obs,
    d.created_at,
    d.updated_at,
    d.clave_origen,
    d.hoja_origen,
    d.fecha_origen,
    d.anio_origen,
    d.estado_origen,
    d.importacion_id,
    d.sustento_imagen <> ''::text AS tiene_sustento_imagen,
    d.cantidad_facturas,
    m.codigo_caja AS im_codigo_caja,
    m.fecha_envio AS im_fecha_envio,
    m.responsable AS im_responsable,
    m.documento_id IS NOT NULL AS im_confirmado,
    p.documento_id IS NOT NULL AND m.documento_id IS NULL AS im_preparado,
    p.codigo_caja AS im_caja_preparada,
    p.responsable AS im_responsable_preparacion,
    live.codigo_caja AS im_live_codigo_caja,
    live.clasificacion_caja AS im_live_clasificacion,
    live.fecha_envio AS im_live_fecha_envio,
        CASE
            WHEN h.decision = 'historico'::text AND live.codigo_caja IS NOT NULL THEN NULL::text
            ELSE h.decision
        END AS im_historical_decision,
        CASE
            WHEN h.decision IS NOT NULL AND live.fecha_envio IS NOT NULL THEN live.responsable_entrega
            ELSE NULL::text
        END AS im_live_responsable_entrega
   FROM documentos d
     LEFT JOIN private.im_envios_confirmados m ON m.documento_id = d.id
     LEFT JOIN private.im_cajas_preparadas p ON p.documento_id = d.id
     LEFT JOIN private.kardex_im_historical_audit h ON h.documento_id = d.id AND h.revoked_at IS NULL AND COALESCE(EXTRACT(year FROM d.fecha_origen)::integer, d.anio_origen, EXTRACT(year FROM d.periodo)::integer) >= 2020 AND COALESCE(EXTRACT(year FROM d.fecha_origen)::integer, d.anio_origen, EXTRACT(year FROM d.periodo)::integer) <= 2024
     LEFT JOIN LATERAL ( SELECT l.codigo_caja,
            l.clasificacion_caja,
            l.fecha_envio,
            l.responsable_entrega
           FROM im_envios_cargos_live l
          WHERE ((l.codigo_cargo = ANY (d.cargos)) OR length(l.codigo_cargo) <= 3 AND regexp_replace(upper(l.codigo_cargo), '^0+(?=[0-9])'::text, ''::text, 'g'::text) = regexp_replace(upper(d.cargos[1]), '^0+(?=[0-9])'::text, ''::text, 'g'::text)) AND (h.decision IS DISTINCT FROM 'historico'::text OR NOT (EXISTS ( SELECT 1
                   FROM documentos other
                  WHERE other.id <> d.id AND ((l.codigo_cargo = ANY (other.cargos)) OR NOT (l.codigo_cargo = ANY (d.cargos)) AND length(l.codigo_cargo) <= 3 AND regexp_replace(upper(l.codigo_cargo), '^0+(?=[0-9])'::text, ''::text, 'g'::text) = regexp_replace(upper(other.cargos[1]), '^0+(?=[0-9])'::text, ''::text, 'g'::text))))) AND (NOT (EXISTS ( SELECT 1
                   FROM private.acond_movimientos am
                  WHERE am.origen = 'nueva'::text AND am.documentos_ids IS NOT NULL AND private.acond_clave(l.codigo_caja) = am.clave AND (private.acond_cargo_clave(l.codigo_cargo) = ANY (private.acond_cargos_claves(am.cargos))))) OR (EXISTS ( SELECT 1
                   FROM private.acond_movimientos am
                     JOIN LATERAL generate_subscripts(am.cargos, 1) idx(pos) ON true
                  WHERE am.origen = 'nueva'::text AND am.clave = private.acond_clave(l.codigo_caja) AND am.documentos_ids[idx.pos] = d.id AND private.acond_cargo_clave(am.cargos[idx.pos]) = private.acond_cargo_clave(l.codigo_cargo))))
          ORDER BY (l.fecha_envio IS NULL) DESC, l.updated_at DESC
         LIMIT 1) live ON true;
CREATE OR REPLACE FUNCTION public.kardex_search(query_text text DEFAULT ''::text, estado_filter text DEFAULT ''::text, tipo_filter text DEFAULT ''::text, ubicacion_filter text DEFAULT ''::text, year_filter text DEFAULT ''::text, invoice_exact boolean DEFAULT false, page_offset integer DEFAULT 0, page_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
 SET enable_nestloop TO 'off'
AS $function$
 with input as (
  select private.kardex_normalize(query_text) as q,
   array(select private.kardex_normalize(t) from regexp_split_to_table(trim(query_text),'[[:space:]]+') t where private.kardex_normalize(t)<>'') as terms
 ), exact_cargo as materialized (
  select d.id from public.documentos d cross join input i where i.q<>'' and exists (
   select 1 from unnest(d.cargos) code where private.kardex_normalize(code)=i.q)
 ), resumen as materialized (
  select * from public.kardex_documentos_resumen
 ), candidates as materialized (
  select id from exact_cargo
  union
  select d.id from public.documentos d cross join input i where i.q=''
  union
  select d.id from public.documentos d cross join input i where i.q<>'' and not exists (select 1 from exact_cargo) and d.busqueda_meta like '%'||i.terms[1]||'%'
  union
  select d.id from public.documentos d cross join input i where i.q<>'' and not exists (select 1 from exact_cargo) and d.busqueda_facturas like '%'||i.terms[1]||'%'
  union
  select d.id from public.requerimientos r join public.documentos d on d.caja_asignada=r.id cross join input i
   where i.q<>'' and not exists (select 1 from exact_cargo) and private.kardex_normalize(r.numero) like '%'||i.terms[1]||'%'
  union
  select m.id from resumen m cross join input i
   where i.q<>'' and not exists (select 1 from exact_cargo) and ((private.kardex_normalize(m.im_codigo_caja) like '%'||i.terms[1]||'%' or private.kardex_normalize(m.im_live_codigo_caja) like '%'||i.terms[1]||'%') or private.kardex_normalize(m.im_responsable) like '%'||i.terms[1]||'%')
 ), matched as materialized (
  select d.id,d.folios,d.kardex,
   (d.busqueda_facturas ~ ('(^|[,;\n])'||i.q||'([,;\n]|$)') and i.q<>'') as exact_match
  from candidates c join public.documentos d on d.id=c.id left join public.requerimientos r on r.id=d.caja_asignada left join resumen m on m.id=d.id cross join input i
  cross join lateral (
    select case
      when m.im_live_fecha_envio is not null then 'Enviado a Iron Mountain'
      when m.im_historical_decision is not null and
        (m.im_confirmado or (d.f_envio is not null and (d.sustento<>'' or d.sustento_imagen<>''))) then 'Enviado a Iron Mountain'
      when m.im_historical_decision='historico' then 'Histórico'
      when m.im_live_codigo_caja is not null
        and coalesce(m.im_live_clasificacion,'') ~* 'por[[:space:]]+solicitud' then 'Caja solicitada'
      when m.im_live_codigo_caja is not null then 'Caja preparada para envío'
      when coalesce(m.im_confirmado,false) or (d.f_envio is not null and (d.sustento<>'' or d.sustento_imagen<>'')) then 'Enviado a Iron Mountain'
      when d.caja_asignada is not null then 'En Proceso de Acondicionamiento'
      else 'Pendiente de Envío' end as estado
  ) status
  cross join lateral (
    select case when m.im_historical_decision is not null and status.estado in ('Histórico','Enviado a Iron Mountain')
      then 'Iron Mountain' else d.ubicacion end as ubicacion
  ) destination
  where (not invoice_exact or exists(select 1 from exact_cargo) or i.q='' or d.busqueda_facturas ~ ('(^|[,;\n])'||i.q||'([,;\n]|$)'))
   and not exists(select 1 from unnest(i.terms) t where not (
    d.busqueda_meta like '%'||t||'%' or d.busqueda_facturas like '%'||t||'%'
    or private.kardex_normalize(r.numero) like '%'||t||'%' or (private.kardex_normalize(m.im_codigo_caja) like '%'||t||'%' or private.kardex_normalize(m.im_live_codigo_caja) like '%'||t||'%') or private.kardex_normalize(m.im_responsable) like '%'||t||'%'))
   and (estado_filter='' or estado_filter=status.estado)
   and (tipo_filter='' or d.tipo_doc=tipo_filter)
   and (ubicacion_filter='' or destination.ubicacion=ubicacion_filter or (ubicacion_filter='sin-dato' and destination.ubicacion is null))
   and (year_filter='' or (year_filter='sin-periodo' and d.periodo is null)
    or (
      (year_filter ~ '^[0-9]{4}$' or year_filter ~ '^origen:[0-9]{4}$')
      and coalesce(extract(year from d.fecha_origen)::integer,
        d.anio_origen,
        extract(year from d.periodo)::integer)
      = case when year_filter ~ '^[0-9]{4}$' then year_filter::integer
          when year_filter ~ '^origen:[0-9]{4}$' then substring(year_filter from 8)::integer
        end
    ))
 ), page as (
  select * from matched order by exact_match desc,kardex desc limit least(greatest(page_limit,1),1000) offset greatest(page_offset,0)
 ), output as (
 select p.kardex,p.exact_match,to_jsonb(v)||jsonb_build_object('facturas_encontradas',
  case when i.q='' or exists(select 1 from exact_cargo) then
   to_jsonb(array_remove(array[
    nullif(btrim(split_part(translate(d.facturas,E';\n',',,'),',',1)),''),
    nullif(btrim(split_part(translate(d.facturas,E';\n',',,'),',',2)),''),
    nullif(btrim(split_part(translate(d.facturas,E';\n',',,'),',',3)),'')
   ],null))
  else coalesce(
   (select jsonb_agg(f.numero) from (
    select distinct btrim(raw) as numero
    from regexp_split_to_table(d.facturas,E'[,;\n]+') raw
    where btrim(raw)<>'' and strpos(private.kardex_normalize(raw),i.q)>0
      and (not invoice_exact or private.kardex_normalize(raw)=i.q)
    limit 10
   ) f),
   (select jsonb_agg(f.numero) from (
    select (hits.m)[1] as numero
    from regexp_matches(d.busqueda_facturas,'[a-z0-9]*'||i.q||'[a-z0-9]*','g') hits(m)
    where not invoice_exact or (hits.m)[1]=i.q
    limit 10
   ) f),
   '[]'::jsonb)
  end) as data
 from page p join public.documentos d on d.id=p.id
 join resumen v on v.id=p.id cross join input i
 )
 select jsonb_build_object('rows',coalesce((select jsonb_agg(data order by exact_match desc,kardex desc) from output),'[]'::jsonb),
  'total',(select count(*) from matched),'folios',(select coalesce(sum(folios),0) from matched),
  'folios_sin_dato',(select count(*) from matched where folios is null));
$function$
;

INSERT INTO public.requerimientos SELECT md5('req'||i)::uuid,'T'||lpad((990000000+i)::text,10,'0') FROM generate_series(1,20) i;
INSERT INTO public.documentos(id,kardex,periodo,anio_origen,folios,cargos,facturas,tipo_doc,caja_asignada,f_envio,sustento,clave_origen)
SELECT md5('doc'||i)::uuid,'SA-'||lpad(i::text,6,'0'),make_date(2020+i%7,1+i%12,1),2020+i%7,CASE WHEN i%13=0 THEN NULL ELSE i%200+1 END,
 CASE WHEN i%29=0 THEN ARRAY[lpad((i-1)::text,4,'0'),lpad(i::text,4,'0')] ELSE ARRAY[lpad(i::text,4,'0')] END,
 (SELECT string_agg('01-0FF01-'||lpad((220000+i*40+j)::text,7,'0'),',') FROM generate_series(1,40) j)
 || CASE WHEN i%31=0 THEN ',01-0FF01-0226940' ELSE '' END
 || CASE WHEN i%17=0 THEN ',GR001,BV001' ELSE '' END,
 CASE WHEN i%11=0 THEN 'Boleta' ELSE 'Facturas-Guia' END,
 CASE WHEN i%10=0 THEN md5('req'||(1+i%20))::uuid END,
 CASE WHEN i%14=0 THEN date '2026-10-01' END,CASE WHEN i%14=0 THEN 'TEST' ELSE '' END,'synthetic-'||i
 FROM generate_series(1,3420) i;
INSERT INTO public.im_envios_cargos
 SELECT i,lpad((i+1000)::text,4,'0'),'T'||(990000000+i),date '2025-01-01'+i%365,'PRUEBA' FROM generate_series(1,1374) i;
INSERT INTO public.im_envios_cargos_live
 SELECT 'synthetic',i,CASE WHEN i%3=0 THEN i::text ELSE lpad(i::text,4,'0') END,'T'||(990000000+i),CASE WHEN i%2=0 THEN date '2026-10-01' END,'PRUEBA','PRUEBA',CASE WHEN i%3=0 THEN 'Por solicitud' ELSE 'Nueva' END,now()+i*interval '1 second' FROM generate_series(1,377) i;
INSERT INTO private.kardex_im_historical_audit SELECT id,'historico',NULL FROM public.documentos WHERE anio_origen<=2024 AND right(kardex,1) IN ('1','3','5','7','9');
INSERT INTO private.acond_movimientos(clave,origen,cargos,documentos_ids)
 SELECT private.acond_clave(l.codigo_caja),'nueva',ARRAY[l.codigo_cargo],ARRAY[md5('doc'||l.sheet_row)::uuid] FROM public.im_envios_cargos_live l WHERE sheet_row<=90;
ANALYZE;
CREATE TEMP TABLE cases(id serial, q text,st text,ty text,loc text,yr text,exact boolean,off integer,lim integer);
INSERT INTO cases(q,st,ty,loc,yr,exact,off,lim) VALUES
 ('022694','','','','',false,0,100),('022694','','','','',false,0,1),('022694','','','','',false,1,1),
 ('01-0FF01-0226940','','','','',true,0,100),('0226','','','','',false,0,100),
 ('0093','','','','',false,0,100),('T990000001','','','','',false,0,100),('T-990000001','','','','',false,0,100),
 ('GR001','','','','',false,0,100),('BV001','','','','',false,0,100),('022694','Histórico','','','2024',false,0,100),
 ('','','','','',false,0,100),('NOEXISTE999','','','','',false,0,100),
 ('022694','','Facturas-Guia','Santa Anita','2026',false,0,100),('022694 PRUEBA','','','','',false,0,100);
CREATE TEMP TABLE results(stage text,id int,elapsed_ms numeric,payload jsonb);
CREATE FUNCTION pg_temp.run_cases(stage_name text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE c record; t timestamptz; answer jsonb;
BEGIN
 FOR c IN SELECT * FROM cases ORDER BY id LOOP
  t:=clock_timestamp();
  answer:=public.kardex_search(c.q,c.st,c.ty,c.loc,c.yr,c.exact,c.off,c.lim);
  INSERT INTO results VALUES(stage_name,c.id,extract(epoch from clock_timestamp()-t)*1000,answer);
 END LOOP;
END $$;
SET statement_timeout='180s';
SELECT pg_temp.run_cases('before');
CREATE TEMP TABLE before_view AS SELECT * FROM public.kardex_documentos_resumen;
CREATE INDEX bench_im_short_norm_idx ON public.im_envios_cargos_live ((regexp_replace(upper(codigo_cargo),'^0+(?=[0-9])','','g'))) WHERE length(codigo_cargo)<=3;
CREATE OR REPLACE VIEW public.kardex_documentos_resumen AS  SELECT d.id,
    d.kardex,
    d.fecha_registro,
    d.tipo_doc,
    d.periodo,
    d.ubicacion,
    d.folios,
    d.cargos,
    d.caja_asignada,
    d.f_envio,
    d.sustento,
    d.usuario,
    d.obs,
    d.created_at,
    d.updated_at,
    d.clave_origen,
    d.hoja_origen,
    d.fecha_origen,
    d.anio_origen,
    d.estado_origen,
    d.importacion_id,
    d.sustento_imagen <> ''::text AS tiene_sustento_imagen,
    d.cantidad_facturas,
    m.codigo_caja AS im_codigo_caja,
    m.fecha_envio AS im_fecha_envio,
    m.responsable AS im_responsable,
    m.documento_id IS NOT NULL AS im_confirmado,
    p.documento_id IS NOT NULL AND m.documento_id IS NULL AS im_preparado,
    p.codigo_caja AS im_caja_preparada,
    p.responsable AS im_responsable_preparacion,
    live.codigo_caja AS im_live_codigo_caja,
    live.clasificacion_caja AS im_live_clasificacion,
    live.fecha_envio AS im_live_fecha_envio,
        CASE
            WHEN h.decision = 'historico'::text AND live.codigo_caja IS NOT NULL THEN NULL::text
            ELSE h.decision
        END AS im_historical_decision,
        CASE
            WHEN h.decision IS NOT NULL AND live.fecha_envio IS NOT NULL THEN live.responsable_entrega
            ELSE NULL::text
        END AS im_live_responsable_entrega
   FROM documentos d
     LEFT JOIN private.im_envios_confirmados m ON m.documento_id = d.id
     LEFT JOIN private.im_cajas_preparadas p ON p.documento_id = d.id
     LEFT JOIN private.kardex_im_historical_audit h ON h.documento_id = d.id AND h.revoked_at IS NULL AND COALESCE(EXTRACT(year FROM d.fecha_origen)::integer, d.anio_origen, EXTRACT(year FROM d.periodo)::integer) >= 2020 AND COALESCE(EXTRACT(year FROM d.fecha_origen)::integer, d.anio_origen, EXTRACT(year FROM d.periodo)::integer) <= 2024
     LEFT JOIN LATERAL ( SELECT l.codigo_caja,
            l.clasificacion_caja,
            l.fecha_envio,
            l.responsable_entrega
           FROM LATERAL (SELECT ex.* FROM public.im_envios_cargos_live ex WHERE ex.codigo_cargo = ANY (d.cargos)
 UNION ALL SELECT sh.* FROM public.im_envios_cargos_live sh WHERE length(sh.codigo_cargo)<=3 AND regexp_replace(upper(sh.codigo_cargo), '^0+(?=[0-9])', '', 'g') = regexp_replace(upper(d.cargos[1]), '^0+(?=[0-9])', '', 'g') AND (sh.codigo_cargo = ANY (d.cargos)) IS NOT TRUE) l
          WHERE ((l.codigo_cargo = ANY (d.cargos)) OR length(l.codigo_cargo) <= 3 AND regexp_replace(upper(l.codigo_cargo), '^0+(?=[0-9])'::text, ''::text, 'g'::text) = regexp_replace(upper(d.cargos[1]), '^0+(?=[0-9])'::text, ''::text, 'g'::text)) AND (h.decision IS DISTINCT FROM 'historico'::text OR NOT (EXISTS ( SELECT 1
                   FROM documentos other
                  WHERE other.id <> d.id AND ((l.codigo_cargo = ANY (other.cargos)) OR NOT (l.codigo_cargo = ANY (d.cargos)) AND length(l.codigo_cargo) <= 3 AND regexp_replace(upper(l.codigo_cargo), '^0+(?=[0-9])'::text, ''::text, 'g'::text) = regexp_replace(upper(other.cargos[1]), '^0+(?=[0-9])'::text, ''::text, 'g'::text))))) AND (NOT (EXISTS ( SELECT 1
                   FROM private.acond_movimientos am
                  WHERE am.origen = 'nueva'::text AND am.documentos_ids IS NOT NULL AND private.acond_clave(l.codigo_caja) = am.clave AND (private.acond_cargo_clave(l.codigo_cargo) = ANY (private.acond_cargos_claves(am.cargos))))) OR (EXISTS ( SELECT 1
                   FROM private.acond_movimientos am
                     JOIN LATERAL generate_subscripts(am.cargos, 1) idx(pos) ON true
                  WHERE am.origen = 'nueva'::text AND am.clave = private.acond_clave(l.codigo_caja) AND am.documentos_ids[idx.pos] = d.id AND private.acond_cargo_clave(am.cargos[idx.pos]) = private.acond_cargo_clave(l.codigo_cargo))))
          ORDER BY (l.fecha_envio IS NULL) DESC, l.updated_at DESC
         LIMIT 1) live ON true;
-- Keep the original planner setting. Enabling nestloop regressed hosted Free benchmark.
ALTER FUNCTION public.kardex_search(text,text,text,text,text,boolean,integer,integer) SET enable_nestloop TO 'off';
ANALYZE public.im_envios_cargos_live;
SELECT pg_temp.run_cases('after');
SELECT c.id,c.q,b.payload->>'total' AS total,round(b.elapsed_ms,2) AS before_ms,round(a.elapsed_ms,2) AS after_ms,b.payload=a.payload AS identical
 FROM cases c JOIN results b ON b.id=c.id AND b.stage='before' JOIN results a ON a.id=c.id AND a.stage='after' ORDER BY c.id;
SELECT stage,round(avg(elapsed_ms),2) avg_ms,round(percentile_cont(0.95) within group(order by elapsed_ms)::numeric,2) p95_case_ms FROM results GROUP BY stage;
DO $$ BEGIN
 IF EXISTS ((SELECT * FROM before_view EXCEPT ALL SELECT * FROM public.kardex_documentos_resumen) UNION ALL (SELECT * FROM public.kardex_documentos_resumen EXCEPT ALL SELECT * FROM before_view)) THEN RAISE EXCEPTION 'View mismatch'; END IF;
 IF EXISTS (SELECT 1 FROM results b JOIN results a USING(id) WHERE b.stage='before' AND a.stage='after' AND b.payload IS DISTINCT FROM a.payload) THEN RAISE EXCEPTION 'RPC mismatch'; END IF;
END $$;
-- No role/ACL equivalence claim: this benchmark tests SQL as local owner only.
