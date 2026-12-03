-- Propuesta exclusiva de folios. Ejecutar solo con respaldo y validación previa.
-- Fuente: Lista de Cargos 2021-2026(2).xlsm, MD5 a0d1fa71e295182cdf7e564ffde28e6c.
-- Los 276 valores existentes coincidieron con la fuente; no se sobrescriben.
-- Mantiene las políticas RLS, los disparadores y el RPC original.
BEGIN;
CREATE OR REPLACE FUNCTION public.kardex_excel_finalizar_con_folios(
  p_anio integer,p_cargo text,p_fecha date,p_filas integer,p_grupos_por_codigo jsonb,p_folios integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE result jsonb; doc_id uuid; actual integer;
BEGIN
  IF p_folios IS NULL OR p_folios<0 THEN
    RAISE EXCEPTION 'FOLIOS_INVALIDOS' USING ERRCODE='22023';
  END IF;
  -- El RPC existente comprueba el acceso administrativo y las reglas operativas.
  result:=public.kardex_excel_finalizar(p_anio,p_cargo,p_fecha,p_filas,p_grupos_por_codigo);
  doc_id:=(result->>'documento_id')::uuid;
  SELECT folios INTO actual FROM public.documentos WHERE id=doc_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FOLIOS_DOCUMENTO_NO_ENCONTRADO'; END IF;
  IF actual IS NOT NULL AND actual<>p_folios THEN
    RAISE EXCEPTION 'FOLIOS_EXISTENTES_DIFIEREN' USING ERRCODE='22023';
  END IF;
  IF actual IS NULL THEN
    UPDATE public.documentos SET folios=p_folios WHERE id=doc_id AND folios IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'FOLIOS_NO_GUARDADOS'; END IF;
  END IF;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.kardex_excel_finalizar_con_folios(integer,text,date,integer,jsonb,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.kardex_excel_finalizar_con_folios(integer,text,date,integer,jsonb,integer) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;

-- Consolidación: antes de ejecutar, revisar que el maestro siga en la revisión verificada.
-- Ejecutar por bloques pequeños y con registro de los IDs modificados.
-- Consulta de preparación, no escribe:
WITH master(cargo,folios) AS (VALUES
 ('933',456),('934',1397),('935',1355),('936',1358),('937',1387),('938',1323),
 ('939',1284),('940',1368),('941',1005),('942',1187),('943',1300),('944',1071),
 ('945',1297),('946',929),('947',962),('948',1384),('949',931),('950',1386),('951',1433)
), candidatos AS (
 SELECT d.id,d.anio_origen,d.cargos[1] AS cargo,d.updated_at,
 CASE WHEN d.anio_origen BETWEEN 2020 AND 2025 AND d.hoja_origen NOT ILIKE '%2026'
 THEN c.cantidad_registros WHEN d.anio_origen=2026 THEN m.folios END AS folios
 FROM public.documentos d
 LEFT JOIN private.kardex_existencias_export_cache c ON c.documento_id=d.id
 LEFT JOIN master m ON m.cargo=d.cargos[1]
 WHERE d.folios IS NULL AND cardinality(d.cargos)=1
)
SELECT anio_origen,count(*) AS pendientes,count(folios) AS verificables,sum(folios) AS total
FROM candidatos GROUP BY anio_origen ORDER BY anio_origen;
