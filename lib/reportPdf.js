// lib/reportPdf.js
//
// Renders a finished report into a PDF (A4) with PDFKit.
//
// FONTS: Noto Sans for Latin text and digits, Noto Sans Devanagari for Hindi.
// Each font file only covers its own script, so every line is split into runs
// and each run is drawn with the right font. The rupee sign is not in the Latin
// file, so "₹" is written "Rs." in the PDF.
//
// The font files live in /fonts and must be shipped with the function
// (see "includeFiles" in vercel.json).

import PDFDocument from 'pdfkit';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const FONT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'fonts');
const FONTS = {
  lat: join(FONT_DIR, 'noto-sans-latin-400-normal.woff'),
  latB: join(FONT_DIR, 'noto-sans-latin-700-normal.woff'),
  dev: join(FONT_DIR, 'noto-sans-devanagari-devanagari-400-normal.woff'),
  devB: join(FONT_DIR, 'noto-sans-devanagari-devanagari-700-normal.woff'),
};

const COLORS = { ink: '#2b2233', maroon: '#86220f', gold: '#b8893a', soft: '#6b6475', rule: '#e3d6bd' };
const DEVANAGARI_RUN = /[\u0900-\u097F\u200C\u200D]+/;
const PAGE = { margin: 56 };

/** Makes text safe for the two bundled fonts. */
export function pdfSafe(text) {
  return String(text || '')
    .replace(/₹/g, 'Rs. ')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/[\u2028\u2029]/g, '\n');
}

/** Splits text into runs of { text, dev }. Only Devanagari characters use the Devanagari font. */
export function splitRuns(text) {
  const runs = [];
  let buf = '';
  let dev = null;
  for (const ch of String(text || '')) {
    const isDev = DEVANAGARI_RUN.test(ch);
    if (dev === null) dev = isDev;
    if (isDev !== dev) {
      runs.push({ text: buf, dev });
      buf = '';
      dev = isDev;
    }
    buf += ch;
  }
  if (buf) runs.push({ text: buf, dev: Boolean(dev) });
  return runs;
}

const fontFor = (dev, bold) => (dev ? (bold ? 'devB' : 'dev') : (bold ? 'latB' : 'lat'));

function runsWidth(doc, runs, size, bold) {
  let w = 0;
  for (const r of runs) w += doc.font(fontFor(r.dev, bold)).fontSize(size).widthOfString(r.text);
  return w;
}

/**
 * Draws mixed-script text with our own word wrapping (PDFKit cannot switch fonts
 * inside one wrapped line). Advances doc.y and adds pages when needed.
 */
function drawText(doc, text, { size, bold = false, color = COLORS.ink, align = 'left', width, lineGap = 4 } = {}) {
  const safe = pdfSafe(text);
  const left = PAGE.margin;
  const lineHeight = size * 1.6 + lineGap;
  const spaceW = doc.font(fontFor(false, bold)).fontSize(size).widthOfString(' ');
  const words = safe.split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = []; let curW = 0;
  for (const word of words) {
    const runs = splitRuns(word);
    const w = runsWidth(doc, runs, size, bold);
    const add = cur.length ? spaceW + w : w;
    if (cur.length && curW + add > width) {
      lines.push({ words: cur, w: curW });
      cur = [{ runs, w }]; curW = w;
    } else {
      cur.push({ runs, w }); curW += add;
    }
  }
  if (cur.length) lines.push({ words: cur, w: curW });

  for (const line of lines) {
    if (doc.y + lineHeight > doc.page.height - PAGE.margin - 30) doc.addPage();
    let x = left;
    if (align === 'center') x = left + (width - line.w) / 2;
    const y = doc.y;
    line.words.forEach((word, wi) => {
      if (wi > 0) x += spaceW;
      for (const r of word.runs) {
        doc.font(fontFor(r.dev, bold)).fontSize(size).fillColor(color)
          .text(r.text, x, y, { lineBreak: false });
        x += doc.font(fontFor(r.dev, bold)).fontSize(size).widthOfString(r.text);
      }
    });
    doc.x = left;
    doc.y = y + lineHeight;
  }
}

function drawRule(doc, color = COLORS.rule) {
  const y = doc.y;
  doc.save().strokeColor(color).lineWidth(0.8)
    .moveTo(PAGE.margin, y).lineTo(doc.page.width - PAGE.margin, y).stroke().restore();
  doc.moveDown(0.6);
}

function ensureSpace(doc, needed) {
  if (doc.y + needed > doc.page.height - PAGE.margin - 30) doc.addPage();
}

/**
 * @param {object} p
 * @param {string} p.title      report title
 * @param {string} p.clientName name on the cover
 * @param {string} p.language   'English' | 'Hindi'
 * @param {{heading:string, text:string}[]} p.sections
 * @param {string} [p.preparedOn] already formatted date
 * @returns {Promise<Buffer>}
 */
export function buildReportPdf({ title, clientName, language, sections, preparedOn = '' }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: PAGE.margin,
      bufferPages: true,
      info: { Title: pdfSafe(title), Author: 'Dr. Sneha Jain - TheHopeTarot', Subject: pdfSafe(title) },
    });
    for (const [name, file] of Object.entries(FONTS)) doc.registerFont(name, file);

    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const width = doc.page.width - PAGE.margin * 2;
    const hindi = language === 'Hindi';

    // ── Cover ──────────────────────────────────────────────────────────────
    doc.rect(0, 0, doc.page.width, 12).fill(COLORS.maroon);
    doc.y = 210;
    drawText(doc, 'TheHopeTarot', { size: 13, bold: true, color: COLORS.gold, align: 'center', width });
    doc.moveDown(0.8);
    drawText(doc, title, { size: 28, bold: true, color: COLORS.maroon, align: 'center', width, lineGap: 6 });
    doc.moveDown(1);
    drawRule(doc, COLORS.gold);
    drawText(doc, hindi ? 'तैयार किया गया' : 'Prepared for', { size: 11, color: COLORS.soft, align: 'center', width });
    doc.moveDown(0.3);
    drawText(doc, clientName || '', { size: 20, bold: true, align: 'center', width });
    doc.moveDown(1.2);
    drawText(doc, hindi ? 'डॉ. स्नेहा जैन द्वारा' : 'By Dr. Sneha Jain', { size: 12, color: COLORS.soft, align: 'center', width });
    if (preparedOn) {
      doc.moveDown(0.3);
      drawText(doc, preparedOn, { size: 10, color: COLORS.soft, align: 'center', width });
    }

    // ── Sections ───────────────────────────────────────────────────────────
    doc.addPage();
    sections.forEach((section, i) => {
      ensureSpace(doc, 120);
      drawText(doc, `${i + 1}. ${section.heading}`, { size: 16, bold: true, color: COLORS.maroon, width, lineGap: 2 });
      doc.moveDown(0.3);
      drawRule(doc);
      String(section.text || '').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).forEach((para) => {
        ensureSpace(doc, 60);
        drawText(doc, para, { size: 11, width, lineGap: 5 });
        doc.moveDown(0.7);
      });
      doc.moveDown(0.8);
    });

    // ── Closing note ───────────────────────────────────────────────────────
    ensureSpace(doc, 110);
    drawRule(doc, COLORS.gold);
    drawText(
      doc,
      hindi
        ? 'यह रिपोर्ट आपके जन्म विवरण और ज्योतिष के सामान्य सिद्धांतों पर आधारित मार्गदर्शन है। यह चिकित्सा, कानूनी या वित्तीय सलाह का विकल्प नहीं है।'
        : 'This report is guidance based on your birth details and general principles of astrology. It is not a substitute for medical, legal or financial advice.',
      { size: 9, color: COLORS.soft, width, lineGap: 3 },
    );

    // ── Footer with page numbers (skip the cover) ──────────────────────────
    const range = doc.bufferedPageRange();
    for (let i = 1; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      const label = `TheHopeTarot  |  ${pdfSafe(title)}  |  ${i}`;
      const runs = splitRuns(label);
      const total = runsWidth(doc, runs, 8, false);
      let x = PAGE.margin + (width - total) / 2;
      const y = doc.page.height - 36;
      for (const r of runs) {
        doc.font(fontFor(r.dev, false)).fontSize(8).fillColor(COLORS.soft).text(r.text, x, y, { lineBreak: false });
        x += doc.font(fontFor(r.dev, false)).fontSize(8).widthOfString(r.text);
      }
    }
    doc.end();
  });
}
