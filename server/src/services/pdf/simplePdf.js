// Minimal single-page PDF writer (no dependency): standard Helvetica fonts (selectable
// text), lines, filled rectangles, one JPEG image (the logo) and optional transparent
// RGB images (a signature, with an alpha soft mask); the page content is deflated.
// Enough for a compact, digitally generated payslip (typically tens of KB).
import zlib from 'node:zlib';

// Standard Adobe metrics (1/1000 em) for characters 32..126.
const HELVETICA = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const HELVETICA_BOLD = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];

/** Text limited to what the standard fonts can show (ASCII); common symbols spelled out. */
export function pdfSafeText(value) {
  return String(value ?? '')
    .replace(/₹/g, 'Rs. ')
    .replace(/[–—]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, '...')
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '');
}

export function textWidth(text, size, bold = false) {
  const table = bold ? HELVETICA_BOLD : HELVETICA;
  let w = 0;
  for (const ch of pdfSafeText(text)) w += table[ch.charCodeAt(0) - 32] ?? 556;
  return (w * size) / 1000;
}

const esc = (t) => pdfSafeText(t).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
const num = (n) => (Math.round(n * 100) / 100).toString();
const rgb = (hex) => {
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => num(parseInt(h.slice(i, i + 2), 16) / 255)).join(' ');
};

/** JPEG size from its SOF marker. */
function jpegSize(buf) {
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7), components: buf[i + 9] };
    }
    i += 2 + len;
  }
  return null;
}

/**
 * A4 portrait page (595 × 842 pt). Coordinates are from the TOP-LEFT (y grows downward)
 * for convenience; converted to PDF space when written.
 */
export class PdfPage {
  constructor({ width = 595.28, height = 841.89 } = {}) {
    this.width = width;
    this.height = height;
    this.ops = [];
    this.image = null;
    this.rgbaImages = [];
  }

  y(top) {
    return this.height - top;
  }

  text(str, x, top, { size = 10, bold = false, color = '#0f172a', align = 'left' } = {}) {
    const w = textWidth(str, size, bold);
    const left = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
    this.ops.push(`BT /${bold ? 'F2' : 'F1'} ${num(size)} Tf ${rgb(color)} rg ${num(left)} ${num(this.y(top) - size * 0.8)} Td (${esc(str)}) Tj ET`);
    return w;
  }

  /** Text rotated by `deg` degrees around its start point (used for the DRAFT watermark). */
  rotatedText(str, x, top, deg, { size = 10, bold = false, color = '#0f172a' } = {}) {
    const r = (deg * Math.PI) / 180;
    const [c, sn] = [Math.cos(r), Math.sin(r)];
    this.ops.push(`BT /${bold ? 'F2' : 'F1'} ${num(size)} Tf ${rgb(color)} rg ${num(c)} ${num(sn)} ${num(-sn)} ${num(c)} ${num(x)} ${num(this.y(top))} Tm (${esc(str)}) Tj ET`);
  }

  line(x1, top1, x2, top2, { color = '#cbd5e1', width = 0.75 } = {}) {
    this.ops.push(`${rgb(color)} RG ${num(width)} w ${num(x1)} ${num(this.y(top1))} m ${num(x2)} ${num(this.y(top2))} l S`);
  }

  rect(x, top, w, h, { fill = null, stroke = null, width = 0.75 } = {}) {
    const parts = [];
    if (fill) parts.push(`${rgb(fill)} rg`);
    if (stroke) parts.push(`${rgb(stroke)} RG ${num(width)} w`);
    parts.push(`${num(x)} ${num(this.y(top + h))} ${num(w)} ${num(h)} re ${fill && stroke ? 'B' : fill ? 'f' : 'S'}`);
    this.ops.push(parts.join(' '));
  }

  /** One JPEG per page (the logo). Drawn `w` points wide, height from its aspect ratio. Returns the height. */
  jpeg(buf, x, top, w) {
    const size = jpegSize(buf);
    if (!size) throw new Error('Not a JPEG image');
    const h = (w * size.height) / size.width;
    this.image = { buf, ...size };
    this.ops.push(`q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(this.y(top + h))} cm /Im1 Do Q`);
    return h;
  }

  /**
   * A transparent image from pre-deflated RGB and alpha planes (8 bits each), drawn `w`
   * points wide at (x, top). Returns the drawn height.
   */
  rgbaImage({ width, height, rgb, alpha }, x, top, w) {
    const h = (w * height) / width;
    const name = `Sg${this.rgbaImages.length + 1}`;
    this.rgbaImages.push({ name, width, height, rgb, alpha });
    this.ops.push(`q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(this.y(top + h))} cm /${name} Do Q`);
    return h;
  }

  /** The finished PDF file. */
  toBuffer({ title = 'Document', author = '' } = {}) {
    const content = zlib.deflateSync(Buffer.from(this.ops.join('\n'), 'latin1'), { level: 9 });
    const objs = [];
    const add = (body) => {
      objs.push(body);
      return objs.length;
    };
    const catalog = add(null);
    const pages = add(null);
    const f1 = add(Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'));
    const f2 = add(Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'));
    const contents = add(Buffer.concat([Buffer.from(`<< /Length ${content.length} /Filter /FlateDecode >>\nstream\n`), content, Buffer.from('\nendstream')]));
    let xobject = '';
    if (this.image) {
      const { buf, width, height, components } = this.image;
      const cs = components === 1 ? '/DeviceGray' : components === 4 ? '/DeviceCMYK' : '/DeviceRGB';
      const im = add(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace ${cs} /BitsPerComponent 8 /Filter /DCTDecode /Length ${buf.length} >>\nstream\n`), buf, Buffer.from('\nendstream')]));
      xobject += ` /Im1 ${im} 0 R`;
    }
    for (const img of this.rgbaImages) {
      const mask = add(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${img.alpha.length} >>\nstream\n`), img.alpha, Buffer.from('\nendstream')]));
      const im = add(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /SMask ${mask} 0 R /Length ${img.rgb.length} >>\nstream\n`), img.rgb, Buffer.from('\nendstream')]));
      xobject += ` /${img.name} ${im} 0 R`;
    }
    if (xobject) xobject = ` /XObject <<${xobject} >>`;
    const page = add(Buffer.from(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${num(this.width)} ${num(this.height)}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >>${xobject} >> /Contents ${contents} 0 R >>`));
    const info = add(Buffer.from(`<< /Title (${esc(title)}) /Author (${esc(author)}) /Producer (ZORX HRMS) >>`));
    objs[catalog - 1] = Buffer.from(`<< /Type /Catalog /Pages ${pages} 0 R >>`);
    objs[pages - 1] = Buffer.from(`<< /Type /Pages /Kids [${page} 0 R] /Count 1 >>`);

    const chunks = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
    let offset = chunks[0].length;
    const offsets = [];
    objs.forEach((body, i) => {
      offsets.push(offset);
      const part = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), body, Buffer.from('\nendobj\n')]);
      chunks.push(part);
      offset += part.length;
    });
    const xref = [`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)].join('');
    chunks.push(Buffer.from(`${xref}trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${offset}\n%%EOF\n`));
    return Buffer.concat(chunks);
  }
}
