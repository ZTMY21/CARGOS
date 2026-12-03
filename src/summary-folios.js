// No consultar Drive ni convertir valores ausentes en cero.
export function persistedFolioTotal(rows){
  let total=0;
  for(const doc of rows){
    if(doc.cargos?.length!==1 || doc.folios===null || doc.folios===undefined || String(doc.folios).trim()==='')return null;
    const value=Number(doc.folios);
    if(!Number.isSafeInteger(value)||value<0)return null;
    total+=value;
    if(!Number.isSafeInteger(total))return null;
  }
  return total;
}

// Misma regla que el índice del maestro: sumar páginas válidas;
// si ninguna fila contiene páginas válidas, usar el número de filas.
export function foliosForImportedRows(rows){
  if(!Array.isArray(rows)||!rows.length)throw Error('FILAS_INVALIDAS');
  let total=0,withPages=0;
  for(const row of rows){
    const raw=String(row[6]??'').trim(), pages=Number(raw);
    if(raw&&Number.isSafeInteger(pages)&&pages>=0){total+=pages;withPages++;}
  }
  const result=withPages?total:rows.length;
  if(!Number.isSafeInteger(result)||result>2147483647)throw Error('FOLIOS_INVALIDOS');
  return result;
}
