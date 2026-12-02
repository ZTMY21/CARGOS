# Diagnóstico de rendimiento de Existencias — 1 de diciembre de 2026

**No hay una migración SQL aprobada o aplicada en este PR.**

## Situación observada

- Base de producción: 3 420 documentos, 3 requerimientos, 377 envíos live y 1 374 envíos históricos; 94 541 491 bytes.
- `pg_stat_statements` acumulado: `kardex_search` 295 llamadas con promedio 4 148,8 ms; `kardex_snapshot` 4 372 llamadas con promedio 2 782,8 ms.
- La función de búsqueda materializa `kardex_documentos_resumen` para todo el catálogo antes de filtrar candidatos. La vista utiliza agregados de envíos IM y una consulta lateral por documento. El contador acumulado de recorridos secuenciales de `im_envios_cargos_live` era 26 037 658.
- En las últimas 24 horas examinadas hubo 739 entradas coincidentes de timeout/57014/PGRST003 en PostgreSQL y 689 en PostgREST. Las dos fuentes pueden describir incidentes superpuestos.

## Restricción de permisos comprobada

Una primera propuesta de búsqueda seleccionaba candidatos directamente desde `im_envios_cargos` y `im_envios_cargos_live`. Las comparaciones de solo lectura con privilegios de administración coincidían en siete consultas y mostraban una mejora posible. **La propuesta se descartó:** `authenticated` carece de `SELECT` sobre `im_envios_cargos_live`; las tablas IM tampoco tienen políticas SELECT para usuarios. Actualmente se consultan por medio de `kardex_documentos_resumen`, cuya seguridad utiliza los privilegios del creador. La nueva función no habría preservado los resultados para las cuentas del aplicativo. Ni los hashes ni los tiempos observados con privilegios de administración son una prueba válida para publicarla.

No elevar privilegios de `kardex_search`, conceder acceso a tablas IM ni alterar RLS como atajo. Una optimización SQL segura debe respetar explícitamente el contrato de permisos de la vista y probarse con sesiones administrativas y normales.

## Siguientes validaciones

1. Obtener un entorno de prueba con la definición SQL y datos representativos. Supabase Branching respondió que requiere Pro en esta organización Free. Se restauró temporalmente el antiguo proyecto `kardex-santa-anita-intervencion-4-preview`: contiene solo 6 documentos y su última migración es del 8 de noviembre, anterior a la versión de producción. No sirve para comparar el rendimiento ni las reglas actuales; se volvió a pausar.
2. Medir y optimizar las agregaciones privadas y la consulta lateral de la vista sin alterar su semántica ni privilegios. Probar `kardex_snapshot`, `kardex_search`, la búsqueda IM y los filtros con `EXPLAIN (ANALYZE, BUFFERS)` bajo el rol efectivo del aplicativo.
3. Comparar salida completa, guías, boletas, cargos históricos, facturas repetidas, paginación y permisos, incluidos usuarios simultáneos y eventos Realtime.
4. Capturar las definiciones previas, conteos y espacio; medir media, p95, errores, CPU, memoria y espacio antes y después. Dejar una reversión verificada antes de cualquier migración y requerir la aprobación del usuario para producción.

La rama de código únicamente mejora la recuperación de errores en el navegador. El Preview sigue utilizando el SQL vigente y no debe presentarse como solución a los timeouts de PostgreSQL.
