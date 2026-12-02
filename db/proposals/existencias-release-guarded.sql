-- Apply only as one transaction after explicit approval. No data changes.
SET LOCAL search_path TO public,extensions;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='45s';
SET LOCAL enable_nestloop=off;
DO $guard$ BEGIN
 IF md5(pg_get_viewdef('public.kardex_documentos_resumen'::regclass,true)) <> '5eaa36c41ef86573d7230e06fdf390bd' THEN RAISE EXCEPTION 'Unexpected view definition'; END IF;
 IF to_regclass('public.im_live_short_norm_idx') IS NOT NULL THEN RAISE EXCEPTION 'Index already exists; inspect before release'; END IF;
END $guard$;
CREATE TEMP TABLE kardex_release_view_before ON COMMIT DROP AS SELECT * FROM public.kardex_documentos_resumen;
CREATE TEMP TABLE kardex_release_acl_before ON COMMIT DROP AS SELECT relowner,relacl,reloptions FROM pg_class WHERE oid='public.kardex_documentos_resumen'::regclass;
CREATE TEMP TABLE kardex_release_roles ON COMMIT DROP AS
SELECT DISTINCT ON (is_admin) u.id AS uid,is_admin FROM (
 SELECT u.id,exists(select 1 from private.kardex_miembros m where m.email=lower(u.email) and m.rol='admin') is_admin
 FROM auth.users u WHERE u.email_confirmed_at IS NOT NULL AND NOT coalesce(u.is_anonymous,false)
) u ORDER BY is_admin,u.id;
CREATE TEMP TABLE kardex_release_role_results(who text primary key, digest text, total text) ON COMMIT DROP;
CREATE TEMP TABLE kardex_release_query ON COMMIT DROP AS SELECT '022694'::text q;
DO $roles$
DECLARE r record; payload jsonb; q text;
BEGIN
 SELECT x.q INTO q FROM kardex_release_query x;
 IF (SELECT count(*) FROM kardex_release_roles)<>2 THEN RAISE EXCEPTION 'Both authorized account types required'; END IF;
 FOR r IN SELECT uid,CASE WHEN is_admin THEN 'admin' ELSE 'guest' END who FROM kardex_release_roles UNION ALL SELECT '00000000-0000-0000-0000-000000000000'::uuid,'denied' LOOP
  PERFORM set_config('request.jwt.claim.sub',r.uid::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',r.uid,'role','authenticated')::text,true);
  SET LOCAL ROLE authenticated;
  IF private.kardex_has_access(false) IS DISTINCT FROM (r.who<>'denied') OR private.kardex_has_access(true) IS DISTINCT FROM (r.who='admin') THEN RAISE EXCEPTION 'Role mismatch'; END IF;
  payload:=public.kardex_search(q,'','','','',false,0,100);
  RESET ROLE;
  IF r.who='denied' AND payload->>'total'<>'0' THEN RAISE EXCEPTION 'Denied role returns rows'; END IF;
  INSERT INTO kardex_release_role_results VALUES(r.who,md5(payload::text),payload->>'total');
 END LOOP;
 PERFORM set_config('request.jwt.claim.sub','',true);
 PERFORM set_config('request.jwt.claims','{}',true);
END $roles$;
CREATE INDEX im_live_short_norm_idx ON public.im_envios_cargos_live ((regexp_replace(upper(codigo_cargo),'^0+(?=[0-9])','','g'))) WHERE length(codigo_cargo)<=3;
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
DO $check$ BEGIN
 IF EXISTS ((SELECT * FROM kardex_release_view_before EXCEPT ALL SELECT * FROM public.kardex_documentos_resumen) UNION ALL (SELECT * FROM public.kardex_documentos_resumen EXCEPT ALL SELECT * FROM kardex_release_view_before)) THEN RAISE EXCEPTION 'View rows changed; rollback'; END IF;
 IF EXISTS (SELECT relowner,relacl,reloptions FROM pg_class WHERE oid='public.kardex_documentos_resumen'::regclass EXCEPT SELECT * FROM kardex_release_acl_before) THEN RAISE EXCEPTION 'View ACL changed; rollback'; END IF;
END $check$;
DO $roles$
DECLARE r record; payload jsonb; q text;
BEGIN
 SELECT x.q INTO q FROM kardex_release_query x;
 FOR r IN SELECT uid,CASE WHEN is_admin THEN 'admin' ELSE 'guest' END who FROM kardex_release_roles UNION ALL SELECT '00000000-0000-0000-0000-000000000000'::uuid,'denied' LOOP
  PERFORM set_config('request.jwt.claim.sub',r.uid::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',r.uid,'role','authenticated')::text,true);
  SET LOCAL ROLE authenticated;
  payload:=public.kardex_search(q,'','','','',false,0,100);
  RESET ROLE;
  IF NOT EXISTS(SELECT 1 FROM kardex_release_role_results b WHERE b.who=r.who AND b.digest=md5(payload::text) AND b.total=payload->>'total') THEN RAISE EXCEPTION 'Role output changed: %',r.who; END IF;
 END LOOP;
 PERFORM set_config('request.jwt.claim.sub','',true);
 PERFORM set_config('request.jwt.claims','{}',true);
END $roles$;

-- ROLLBACK PROCEDURE (separate transaction; commented out)
-- -- Manual rollback if necessary; does not change data or grants.
-- SET LOCAL search_path TO public,extensions;
-- SET LOCAL lock_timeout='2s';
-- CREATE OR REPLACE VIEW public.kardex_documentos_resumen AS  SELECT d.id,
--     d.kardex,
--     d.fecha_registro,
--     d.tipo_doc,
--     d.periodo,
--     d.ubicacion,
--     d.folios,
--     d.cargos,
--     d.caja_asignada,
--     d.f_envio,
--     d.sustento,
--     d.usuario,
--     d.obs,
--     d.created_at,
--     d.updated_at,
--     d.clave_origen,
--     d.hoja_origen,
--     d.fecha_origen,
--     d.anio_origen,
--     d.estado_origen,
--     d.importacion_id,
--     d.sustento_imagen <> ''::text AS tiene_sustento_imagen,
--     d.cantidad_facturas,
--     m.codigo_caja AS im_codigo_caja,
--     m.fecha_envio AS im_fecha_envio,
--     m.responsable AS im_responsable,
--     m.documento_id IS NOT NULL AS im_confirmado,
--     p.documento_id IS NOT NULL AND m.documento_id IS NULL AS im_preparado,
--     p.codigo_caja AS im_caja_preparada,
--     p.responsable AS im_responsable_preparacion,
--     live.codigo_caja AS im_live_codigo_caja,
--     live.clasificacion_caja AS im_live_clasificacion,
--     live.fecha_envio AS im_live_fecha_envio,
--         CASE
--             WHEN h.decision = 'historico'::text AND live.codigo_caja IS NOT NULL THEN NULL::text
--             ELSE h.decision
--         END AS im_historical_decision,
--         CASE
--             WHEN h.decision IS NOT NULL AND live.fecha_envio IS NOT NULL THEN live.responsable_entrega
--             ELSE NULL::text
--         END AS im_live_responsable_entrega
--    FROM documentos d
--      LEFT JOIN private.im_envios_confirmados m ON m.documento_id = d.id
--      LEFT JOIN private.im_cajas_preparadas p ON p.documento_id = d.id
--      LEFT JOIN private.kardex_im_historical_audit h ON h.documento_id = d.id AND h.revoked_at IS NULL AND COALESCE(EXTRACT(year FROM d.fecha_origen)::integer, d.anio_origen, EXTRACT(year FROM d.periodo)::integer) >= 2020 AND COALESCE(EXTRACT(year FROM d.fecha_origen)::integer, d.anio_origen, EXTRACT(year FROM d.periodo)::integer) <= 2024
--      LEFT JOIN LATERAL ( SELECT l.codigo_caja,
--             l.clasificacion_caja,
--             l.fecha_envio,
--             l.responsable_entrega
--            FROM im_envios_cargos_live l
--           WHERE ((l.codigo_cargo = ANY (d.cargos)) OR length(l.codigo_cargo) <= 3 AND regexp_replace(upper(l.codigo_cargo), '^0+(?=[0-9])'::text, ''::text, 'g'::text) = regexp_replace(upper(d.cargos[1]), '^0+(?=[0-9])'::text, ''::text, 'g'::text)) AND (h.decision IS DISTINCT FROM 'historico'::text OR NOT (EXISTS ( SELECT 1
--                    FROM documentos other
--                   WHERE other.id <> d.id AND ((l.codigo_cargo = ANY (other.cargos)) OR NOT (l.codigo_cargo = ANY (d.cargos)) AND length(l.codigo_cargo) <= 3 AND regexp_replace(upper(l.codigo_cargo), '^0+(?=[0-9])'::text, ''::text, 'g'::text) = regexp_replace(upper(other.cargos[1]), '^0+(?=[0-9])'::text, ''::text, 'g'::text))))) AND (NOT (EXISTS ( SELECT 1
--                    FROM private.acond_movimientos am
--                   WHERE am.origen = 'nueva'::text AND am.documentos_ids IS NOT NULL AND private.acond_clave(l.codigo_caja) = am.clave AND (private.acond_cargo_clave(l.codigo_cargo) = ANY (private.acond_cargos_claves(am.cargos))))) OR (EXISTS ( SELECT 1
--                    FROM private.acond_movimientos am
--                      JOIN LATERAL generate_subscripts(am.cargos, 1) idx(pos) ON true
--                   WHERE am.origen = 'nueva'::text AND am.clave = private.acond_clave(l.codigo_caja) AND am.documentos_ids[idx.pos] = d.id AND private.acond_cargo_clave(am.cargos[idx.pos]) = private.acond_cargo_clave(l.codigo_cargo))))
--           ORDER BY (l.fecha_envio IS NULL) DESC, l.updated_at DESC
--          LIMIT 1) live ON true;
-- DROP INDEX IF EXISTS public.im_live_short_norm_idx;
-- 