// Asisto | Listados de facturación en PDF y Excel, 5.00.385 | 2026-12-30
'use strict';

const fmt = n => n == null ? 'Pendiente' : n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const date = iso => iso.split('-').reverse().join('/');
function sheets(report, admin) {
  const range = p => date(p.from) + ' al ' + date(p.cut);
  const period = report.period;
  const subtitle = (period.open ? 'Estimación al ' + date(period.cut) : 'Período cerrado') +
    '   ·   ' + (report.fx.rate ? 'Dólar BCRA $ ' + fmt(report.fx.rate) + ' ' + report.fx.date + (report.fx.stale ? ' (último disponible)' : '') : 'Cotización pendiente');
  const rows = admin ? report.rows.filter(r => r.enabled) : report.rows;
  const title = admin ? 'Listado de facturación' : 'Mis consumos · ' + rows[0].owner;
  const main = {
    name: 'Facturación', title, subtitle, period: date(period.from) + ' al ' + date(period.to),
    headers: ['Titular','Mensajes','Ventanas','WhatsApp','IA','Otros','Consumo','Mínimo','Ajuste','Total ARS'],
    keys: ['owner','messages','windows','wa','ai','extra','usage','minimum','adjustment','total'],
    numeric: 3, rows: [...rows],
    note: admin ? report.totals.count + ' titulares con cobro activo. Excluidos por cobro desactivado: ' + report.totals.excluded + '.'
      : rows[0].enabled ? 'Importes en pesos. El mínimo se aplica una sola vez al titular.' : 'Cobro desactivado.'
  };
  if (admin) main.rows.push({ ...report.totals, owner: 'TOTAL', minimum: '' });
  const tabs = [main];
  if (report.previous) {
    const prior = new Map(report.previous.rows.map(r => [r.owner,r]));
    const comparison = {
      name: 'Comparación', title: 'Comparación de períodos', subtitle,
      period: range(report.previous.period) + '   /   ' + range(period),
      headers: ['Titular','Mens. ant.','Mens. act.','Consumo ant.','Consumo act.','Total ant.','Total act.','Dif. ARS'],
      keys: ['owner','before','messages','oldUsage','usage','oldTotal','total','diff'], numeric: 3,
      rows: rows.map(r => {
        const old = prior.get(r.owner);
        return { ...r, before: old.messages, oldUsage: old.usage, oldTotal: old.total,
          diff: old.total == null || r.total == null ? null : Number((r.total - old.total).toFixed(2)) };
      }), note: 'Anterior y actual calculados con la misma cotización. Importes en pesos.'
    };
    tabs.push(comparison);
  }
  return tabs;
}

async function workbook(tabs) {
  const Excel = require('exceljs');
  const book = new Excel.Workbook();
  for (const tab of tabs) {
    const s = book.addWorksheet(tab.name, { views: [{ state: 'frozen', ySplit: 4 }], pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    const band = (row, color) => {
      row.height = 22;
      row.eachCell(cell => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: color } };
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        cell.alignment = { ...cell.alignment, vertical: 'middle' };
      });
    };
    const caption = value => {
      const row = s.addRow([value]);
      s.mergeCells(row.number,1,row.number,tab.headers.length);
      return row;
    };
    band(caption('Asisto   /   ' + tab.title), 'FF102F4B');
    caption(tab.period);
    caption(tab.subtitle);
    band(s.addRow(tab.headers),'FF06796F');
    tab.keys.forEach((key,i) => { s.getColumn(i+1).width = i ? (i < tab.numeric ? 14 : 19) : Math.max(18,...tab.rows.map(r => r.owner.length + 3)); });
    for (const row of tab.rows) {
      const line = s.addRow(tab.keys.map(k => row[k] ?? 'Pendiente'));
      line.eachCell((cell, col) => {
        if (col > tab.numeric && typeof cell.value === 'number') cell.numFmt = '"$" #,##0.00';
      });
      if (row === tab.rows.at(-1) && row.owner === 'TOTAL') band(line,'FF102F4B');
    }
    caption(tab.note);
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

function pdf(tabs) {
  const PDF = require('pdfkit');
  const doc = new PDF({ size:'A4', layout:'landscape', margin:26, autoFirstPage:false });
  const buffers = [];
  const result = new Promise((resolve, reject) => {
    doc.on('data', data => buffers.push(data));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(buffers)));
  });
  let page = 0;
  for (const tab of tabs) {
    let y;
    function line(values, band) {
      const w = doc.page.width - 52, col = (w - 110) / (values.length-1);
      doc.font(band ? 'Helvetica-Bold' : 'Helvetica').fontSize(9);
      const h = Math.max(23, doc.heightOfString(String(values[0]), { width: 102 }) + 10);
      if (y + h > 535) heading();
      if (band) doc.rect(26,y,w,h).fill('#0d4056');
      doc.fillColor(band ? '#ffffff' : '#153049');
      values.forEach((v,i) => {
        const width = (i ? col : 110) - 8;
        let size = 9;
        doc.fontSize(size);
        while (doc.widthOfString(String(v)) > width && size > 7 && i) {
          size -= 0.5;
          doc.fontSize(size);
        }
        doc.text(String(v),30 + (i ? 110 + (i-1)*col : 0),y+6,{width,align:i?'right':'left'});
      });
      y += h;
      doc.moveTo(26,y).lineTo(26+w,y).strokeColor('#d4e3e9').stroke();
    }
    function heading() {
      doc.addPage();
      doc.fillColor('#006f63').font('Helvetica-Bold').fontSize(18).text('Asisto   /   ' + tab.title,26,27);
      doc.fillColor('#17394b').fontSize(12).text(tab.period,26,53);
      doc.font('Helvetica').fontSize(10).text(tab.subtitle,26,72);
      doc.text(tab.note,26,548,{width:700});
      doc.text('Pág. ' + (++page),745,548);
      y = 95;
      line(tab.headers,true);
    }
    heading();
    for (const row of tab.rows) line(tab.keys.map((key,i) => i < tab.numeric || row[key] === '' ? row[key] : fmt(row[key])),row.owner === 'TOTAL');
  }
  doc.end();
  return result;
}

module.exports = { sheets, workbook, pdf };
