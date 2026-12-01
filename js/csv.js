// Minimaler CSV-Parser (RFC 4180): Anführungszeichen, "" als Escape, CRLF/LF, optionales BOM.
export function detectDelimiter(headerLine) {
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let inQ = false;
  for (const ch of headerLine) {
    if (ch === '"') inQ = !inQ;
    else if (!inQ && ch in counts) counts[ch]++;
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
}

export function parseCsv(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = detectDelimiter(firstLine);
  const rows = [];
  let row = [], field = '', inQ = false, i = 0, line = 1, rowLine = 1;
  const endRow = () => {
    row.push(field); field = '';
    if (!(row.length === 1 && row[0] === '')) rows.push({ line: rowLine, cells: row });
    row = [];
  };
  while (i < text.length) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false;
      } else { if (ch === '\n') line++; field += ch; }
    } else if (ch === '"') inQ = true;
    else if (ch === delimiter) { row.push(field); field = ''; }
    else if (ch === '\r') { /* ignorieren */ }
    else if (ch === '\n') { endRow(); line++; rowLine = line; }
    else field += ch;
    i++;
  }
  if (inQ) return { delimiter, rows, unterminatedQuote: true };
  if (field !== '' || row.length) endRow();
  return { delimiter, rows, unterminatedQuote: false };
}
