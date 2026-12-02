# Existencias: propuesta SQL pendiente de validación aislada

Estado al 1 de diciembre de 2026: **no aplicada** a la base de producción.

## Diagnóstico

- Producción: `ab6d1db6d9b6b47c419924379b68916c93a7e7ca`.
- Base: 3 420 documentos, 3 requerimientos, 377 filas en `im_envios_cargos_live`, 1 374 filas en `im_envios_cargos` y 94 541 491 bytes de base de datos.
- `pg_stat_statements` acumulado: `kardex_search` 295 llamadas, promedio 4 148,8 ms; `kardex_snapshot` 4 372 llamadas, promedio 2 782,8 ms. Son promedios históricos, no mediciones A/B.
- Últimas 24 horas consultadas: 739 entradas coincidentes de PostgreSQL y 689 de PostgREST para timeout/57014/PGRST003. Las dos fuentes pueden describir los mismos incidentes.
- La función actual materializa `kardex_documentos_resumen` para **todo** el catálogo y luego selecciona candidatos. La vista combina envíos IM y hace trabajo repetido para cada documento.

## Cambio propuesto

`kardex_search_candidate_first.sql` encuentra candidatos por documento, requerimiento y tablas de IM y construye la misma vista únicamente para esos IDs. El conjunto previo a los filtros finales de IM es un superconjunto: la función sigue comprobando los campos efectivos de la vista, por lo que las prioridades y la salida JSON original se conservan. Para coincidencia exacta de factura, las fuentes IM no pueden aportar otra fila válida y se omiten. No requiere tablas, índices ni duplicados nuevos.

Se ejecutó el cuerpo candidato **como SELECT de solo lectura en producción**, con `enable_nestloop=off` igual que la función actual. Coincidieron los JSON completos mediante hash en factura completa, factura exacta, factura parcial de 27 cargos, cargo, código de caja y filtro anual; también coincidió una consulta con filtro de estado sin filas. La lectura propuesta tardó 1 609 ms para una factura y 2 087 ms para una caja en dos planes aislados. Una medición de la función actual para otra factura tardó 5 206 ms. Estas observaciones no constituyen una prueba bajo concurrencia ni garantizan menos de un segundo. La vista sigue siendo costosa y `kardex_snapshot` permanece sin optimizar.

## Condiciones antes de aplicar

1. Usar un entorno de validación con la misma definición SQL y una copia controlada de datos representativos. Supabase Branching devolvió `Branching is supported only on the Pro plan or above` en la organización Free; no se creó una rama de base de datos.
2. Comparar facturas repetidas, guía, boleta, caja, filtros, paginación, roles y búsqueda simultánea. Verificar que el JSON coincida fila por fila.
3. Medir promedio, p95, CPU, lecturas, errores, espacio y concurrencia antes y después. Probar el Preview de Vercel con la base de validación y sus permisos.
4. Capturar la definición actual con `pg_get_functiondef('public.kardex_search(text,text,text,text,text,boolean,integer,integer)'::regprocedure)`, conservarla fuera de producción y aplicar la propuesta solamente tras aprobación.
5. Si falla, ejecutar `CREATE OR REPLACE FUNCTION` con la definición capturada. Verificar permisos, búsqueda y conteos; el cambio no toca datos ni requiere revertir registros.

El Preview de código puede revisar la gestión de errores y la reconexión, pero si apunta a la base de producción seguirá usando la función SQL antigua. No afirmar una mejora SQL desplegada por verlo funcionando en Vercel.
