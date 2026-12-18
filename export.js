// UTF-8 with BOM for Hebrew in spreadsheet apps. Quote every cell; guard formulas as a fallback.
export function wordsCsv(words) {
  const cell = value => {
    let text = String(value);
    if (/^\s*[=+\-@\t\r]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  };
  return '\uFEFF' + [['מילה','מספר הופעות'], ...words.map(({word,count}) => [word,count])]
    .map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
