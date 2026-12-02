-- EXPERIMENTO AISLADO. No es una migración ni debe ejecutarse en producción.
-- Requiere copia local del esquema vigente, datos sintéticos representativos,
-- y SET kardex.local_test = 'yes'; en una sesión local de psql.
BEGIN;
DO $guard$ BEGIN
 IF current_setting('kardex.local_test',true) IS DISTINCT FROM 'yes'
 OR (inet_server_addr() IS NOT NULL AND NOT (inet_server_addr() <<= inet '127.0.0.0/8' OR inet_server_addr() = inet '::1')) THEN
   RAISE EXCEPTION 'Solo entorno local aislado';
 END IF;
END $guard$;
CREATE TEMP TABLE baseline_view AS SELECT * FROM public.kardex_documentos_resumen;
CREATE TEMP TABLE baseline_acl AS SELECT relowner,relacl,reloptions FROM pg_class WHERE oid='public.kardex_documentos_resumen'::regclass;
CREATE TEMP TABLE baseline_rpc_acl AS SELECT proowner,proacl,prosecdef,proconfig FROM pg_proc WHERE oid='public.kardex_search(text,text,text,text,text,boolean,integer,integer)'::regprocedure;
-- Crear casos de consulta sintéticos representativos antes de ejecutar.
-- Los códigos son fixtures, no datos reales. Se verifica también consulta vacía y paginación.
CREATE TEMP TABLE cases(q text, st text, ty text, loc text, yr text, exact boolean, off integer, lim integer);
INSERT INTO cases VALUES
 ('022694','','','','',false,0,100),('022694','','','','',false,0,1),('022694','','','','',false,1,1),
 ('01-0FF01-0226940','','','','',true,0,100),('0226','','','','',false,0,100),
 ('0933','','','','',false,0,100),('T990000001','','','','',false,0,100),
 ('T-990000001','','','','',false,0,100),('GR001','','','','',false,0,100),
 ('BV001','','','','',false,0,100),('022694','Histórico','','','2024',false,0,100),
 ('','','','','',false,0,100),('NOEXISTE999','','','','',false,0,100);
CREATE TEMP TABLE baseline_search AS SELECT c.*,public.kardex_search(q,st,ty,loc,yr,exact,off,lim) AS result FROM cases c;
EXPLAIN (ANALYZE,BUFFERS,TIMING OFF) SELECT id,im_live_codigo_caja FROM public.kardex_documentos_resumen;
-- Preserva propietario, ACL, opciones, precedencia y filtros de la vista.
-- Divide OR en ramas disjuntas para habilitar el índice existente por código.
DO $view$
DECLARE original text; candidate text; anchor text:='FROM im_envios_cargos_live l';
BEGIN
 original:=pg_get_viewdef('public.kardex_documentos_resumen'::regclass,true);
 IF (length(original)-length(replace(original,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'Vista distinta de la revisada'; END IF;
 candidate:=replace(original,anchor,
 'FROM LATERAL (SELECT ex.* FROM public.im_envios_cargos_live ex WHERE ex.codigo_cargo = ANY (d.cargos) UNION ALL SELECT sh.* FROM public.im_envios_cargos_live sh WHERE length(sh.codigo_cargo)<=3 AND regexp_replace(upper(sh.codigo_cargo), ''^0+(?=[0-9])'', '''', ''g'') = regexp_replace(upper(d.cargos[1]), ''^0+(?=[0-9])'', '''', ''g'') AND (sh.codigo_cargo = ANY (d.cargos)) IS NOT TRUE) l');
 EXECUTE 'CREATE OR REPLACE VIEW public.kardex_documentos_resumen AS '||candidate;
END $view$;
-- Reducir resumen para cargo exacto o factura exacta. En coincidencia parcial
-- sin cargo exacto conservar TODO el universo IM: no asumir que seis dígitos
-- significan factura ni descartar coincidencias por caja o responsable.
-- No modificar SECURITY INVOKER ni acceder a tablas privadas desde la RPC.
DO $rpc$
DECLARE original text; candidate text;
anchor text:='select * from public.kardex_documentos_resumen';
replacement text:=$replace$select v.* from public.kardex_documentos_resumen v cross join input i
  where (exists(select 1 from exact_cargo) and v.id in (select id from exact_cargo))
     or (not exists(select 1 from exact_cargo) and (
       not invoice_exact or i.q='' or exists(
         select 1 from public.documentos d where d.id=v.id
         and d.busqueda_facturas like '%'||i.q||'%' -- superset; el predicado exacto original permanece intacto
       )
     ))$replace$;
BEGIN
 original:=pg_get_functiondef('public.kardex_search(text,text,text,text,text,boolean,integer,integer)'::regprocedure);
 IF (length(original)-length(replace(original,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'RPC distinta de la revisada'; END IF;
 candidate:=replace(original,anchor,replacement);
 EXECUTE candidate;
END $rpc$;
DO $check$ BEGIN
 IF EXISTS ((SELECT * FROM baseline_view EXCEPT ALL SELECT * FROM public.kardex_documentos_resumen) UNION ALL (SELECT * FROM public.kardex_documentos_resumen EXCEPT ALL SELECT * FROM baseline_view)) THEN RAISE EXCEPTION 'Cambió la vista'; END IF;
 IF EXISTS (SELECT 1 FROM baseline_search b WHERE b.result IS DISTINCT FROM public.kardex_search(q,st,ty,loc,yr,exact,off,lim)) THEN RAISE EXCEPTION 'Cambió una respuesta de búsqueda'; END IF;
 IF EXISTS (SELECT relowner,relacl,reloptions FROM pg_class WHERE oid='public.kardex_documentos_resumen'::regclass EXCEPT SELECT * FROM baseline_acl) THEN RAISE EXCEPTION 'Cambió ACL de vista'; END IF;
 IF EXISTS (SELECT proowner,proacl,prosecdef,proconfig FROM pg_proc WHERE oid='public.kardex_search(text,text,text,text,text,boolean,integer,integer)'::regprocedure EXCEPT SELECT * FROM baseline_rpc_acl) THEN RAISE EXCEPTION 'Cambió ACL de RPC'; END IF;
END $check$;
EXPLAIN (ANALYZE,BUFFERS,TIMING OFF) SELECT id,im_live_codigo_caja FROM public.kardex_documentos_resumen;
-- Esta comparación como propietario NO certifica RLS ni tiempos p95.
-- Repetir con JWT de administrador, consulta y no autorizado; datos con
-- duplicados, conflictos históricos, empates y todas las páginas.
-- Si el plan no mejora o cambia la respuesta, descartar. Nunca COMMIT aquí.
ROLLBACK;
