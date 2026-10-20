/**
 * Export an array of objects as a CSV file download in the browser.
 *
 * The UTF-8 BOM makes Excel read accents correctly. French Excel expects `;`
 * (the comma is its decimal mark): with `,` every row landed in one column.
 */
export function exportCsv<T extends Record<string, unknown>>(
  rows: T[],
  filename: string,
  columns?: { key: keyof T; label: string }[],
  separator: ',' | ';' = ',',
) {
  if (rows.length === 0) return;

  const cols = columns || Object.keys(rows[0]).map((key) => ({ key: key as keyof T, label: String(key) }));

  const escape = (val: unknown) => {
    const str = val == null ? '' : String(val);
    // Wrap in quotes if it contains the separator, a quote, or a line break
    if (str.includes(separator) || str.includes('"') || /[\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const header = cols.map((c) => escape(c.label)).join(separator);
  const body = rows.map((row) => cols.map((c) => escape(row[c.key])).join(separator)).join('\r\n');
  const csv = `﻿${header}\r\n${body}`;

  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  // Revoked right away, the download can be cancelled in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
