import { cargoYear } from './cargo-year.js';
import { addMonths, limaDate, validDate } from './rules.js';

// Receives the same authoritative, deduplicated snapshot used by the Resumen KPIs.
// A missing date is classified only when its year alone proves it is overdue.
export function annualCargoSummary(docs, now = new Date(), isSent = () => false) {
  const today = limaDate(now);
  const currentYear = Number(today.slice(0, 4));
  const rows = new Map();
  for (let year = 2020; year <= currentYear; year++) {
    rows.set(String(year), { upcoming: 0, overdue: 0, sent: 0, unresolved: 0 });
  }
  let outside = 0;
  for (const doc of docs) {
    const amount = doc.cargos?.length || 0;
    if (!amount) continue;
    const year = cargoYear(doc);
    const row = rows.get(year);
    if (!row) { outside += amount; continue; }
    if (isSent(doc)) { row.sent += amount; continue; }
    const date = validDate(doc.periodo) || validDate(doc.fechaOrigen);
    if (date) {
      row[today > addMonths(date, 6) ? 'overdue' : 'upcoming'] += amount;
    } else if (Number(year) < currentYear - 1) {
      row.overdue += amount;
    } else {
      row.unresolved += amount;
    }
  }
  return { rows, outside };
}
