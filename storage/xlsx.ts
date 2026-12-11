import { getVisibleFields, resolveFieldValue } from '../core/transforms';
import type { FieldDef, StoredRow } from '../shared/types';
import type { ExportFormatOptions } from './export';

export const XLSX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const textEncoder = new TextEncoder();

// XML 1.0 prohibits C0 control characters except TAB (0x09), LF (0x0A), and CR (0x0D).
// eslint-disable-next-line no-control-regex
const INVALID_XML_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function updateCrc32(crc: number, bytes: Uint8Array): number {
  let c = crc;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return c;
}

export function crc32(bytes: Uint8Array): number {
  return (updateCrc32(0xffffffff, bytes) ^ 0xffffffff) >>> 0;
}

export function columnLetter(indexZeroBased: number): string {
  let n = indexZeroBased + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function escapeXmlText(value: string): string {
  return String(value ?? '')
    .replace(INVALID_XML_CHARS_RE, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeSheetName(name: string): string {
  const cleaned = name.replace(/[[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').trim();
  return (cleaned || 'Sheet1').slice(0, 31);
}

function formatInlineStringCell(colIdx: number, rowNumber: number, value: string, styleIndex?: number): string {
  const ref = `${columnLetter(colIdx)}${rowNumber}`;
  const styleAttr = styleIndex !== undefined ? ` s="${styleIndex}"` : '';
  const escaped = escapeXmlText(value);
  const needsPreserve = escaped.length > 0 && (/^\s|\s$|[\r\n]/.test(value) || value.includes('  '));
  const tAttr = needsPreserve ? ' xml:space="preserve"' : '';
  return `<c r="${ref}"${styleAttr} t="inlineStr"><is><t${tAttr}>${escaped}</t></is></c>`;
}

function formatWorksheetRow(rowNumber: number, values: string[], styleIndex?: number): string {
  let cells = '';
  for (let i = 0; i < values.length; i++) {
    cells += formatInlineStringCell(i, rowNumber, values[i], styleIndex);
  }
  return `<row r="${rowNumber}">${cells}</row>`;
}

function contentTypesXml(): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '</Types>'
  );
}

function rootRelsXml(): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>'
  );
}

function workbookXml(sheetName: string): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    `<sheets><sheet name="${escapeXmlText(sanitizeSheetName(sheetName))}" sheetId="1" r:id="rId1"/></sheets>` +
    '</workbook>'
  );
}

function workbookRelsXml(): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>'
  );
}

function stylesXml(): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="2">' +
    '<font><sz val="11"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><name val="Calibri"/></font>' +
    '</fonts>' +
    '<fills count="3">' +
    '<fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFEEF3EF"/><bgColor indexed="64"/></patternFill></fill>' +
    '</fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="2">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
    '</cellXfs>' +
    '</styleSheet>'
  );
}

interface ZipEntryInput {
  name: string;
  chunks: Uint8Array[];
}

interface PreparedZipEntry {
  nameBytes: Uint8Array;
  method: 0 | 8;
  crc: number;
  uncompressedSize: number;
  compressedSize: number;
  dataChunks: Uint8Array[];
}

async function compressRawDeflate(chunks: Uint8Array[]): Promise<Uint8Array[] | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    const reader = cs.readable.getReader();

    const writePromise = (async () => {
      for (const chunk of chunks) {
        const copy = new Uint8Array(chunk.byteLength);
        copy.set(chunk);
        await writer.write(copy);
      }
      await writer.close();
    })();

    const out: Uint8Array[] = [];
    const readPromise = (async () => {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) out.push(value);
      }
    })();

    await Promise.all([writePromise, readPromise]);
    return out;
  } catch {
    return null;
  }
}

async function prepareZipEntry(entry: ZipEntryInput): Promise<PreparedZipEntry> {
  const nameBytes = textEncoder.encode(entry.name);
  let runningCrc = 0xffffffff;
  let uncompressedSize = 0;

  for (const chunk of entry.chunks) {
    runningCrc = updateCrc32(runningCrc, chunk);
    uncompressedSize += chunk.byteLength;
  }
  const finalCrc = (runningCrc ^ 0xffffffff) >>> 0;

  const deflated = uncompressedSize > 64 ? await compressRawDeflate(entry.chunks) : null;
  if (deflated) {
    let compressedSize = 0;
    for (const c of deflated) compressedSize += c.byteLength;
    if (compressedSize < uncompressedSize) {
      return {
        nameBytes,
        method: 8,
        crc: finalCrc,
        uncompressedSize,
        compressedSize,
        dataChunks: deflated
      };
    }
  }

  return {
    nameBytes,
    method: 0,
    crc: finalCrc,
    uncompressedSize,
    compressedSize: uncompressedSize,
    dataChunks: entry.chunks
  };
}

function getDosTimestamp(date = new Date()): { time: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const time = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((date.getSeconds() >> 1) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f);
  return { time, dosDate };
}

function toBlobBuffer(bytes: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  return buf;
}

async function buildZipBlob(entries: ZipEntryInput[], mimeType: string): Promise<Blob> {
  const prepared = await Promise.all(entries.map(prepareZipEntry));
  const { time, dosDate } = getDosTimestamp();
  const blobParts: BlobPart[] = [];
  const centralHeaders: Uint8Array[] = [];
  let offset = 0;

  for (const entry of prepared) {
    const localHeader = new Uint8Array(30 + entry.nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true); // Version needed (2.0)
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, entry.method, true);
    lv.setUint16(10, time, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, entry.crc, true);
    lv.setUint32(18, entry.compressedSize, true);
    lv.setUint32(22, entry.uncompressedSize, true);
    lv.setUint16(26, entry.nameBytes.length, true);
    lv.setUint16(28, 0, true); // Extra field length
    localHeader.set(entry.nameBytes, 30);

    blobParts.push(toBlobBuffer(localHeader));
    for (const chunk of entry.dataChunks) {
      blobParts.push(toBlobBuffer(chunk));
    }

    const central = new Uint8Array(46 + entry.nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central directory header signature
    cv.setUint16(4, 20, true); // Version made by
    cv.setUint16(6, 20, true); // Version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, entry.method, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, entry.crc, true);
    cv.setUint32(20, entry.compressedSize, true);
    cv.setUint32(24, entry.uncompressedSize, true);
    cv.setUint16(28, entry.nameBytes.length, true);
    cv.setUint16(30, 0, true); // Extra length
    cv.setUint16(32, 0, true); // Comment length
    cv.setUint16(34, 0, true); // Disk number
    cv.setUint16(36, 0, true); // Internal attrs
    cv.setUint32(38, 0, true); // External attrs
    cv.setUint32(42, offset, true); // Relative offset of local header
    central.set(entry.nameBytes, 46);
    centralHeaders.push(central);

    offset += localHeader.length + entry.compressedSize;
  }

  let centralSize = 0;
  for (const ch of centralHeaders) {
    blobParts.push(toBlobBuffer(ch));
    centralSize += ch.length;
  }

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); // End of central directory signature
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, prepared.length, true);
  ev.setUint16(10, prepared.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);
  blobParts.push(toBlobBuffer(eocd));

  return new Blob(blobParts, { type: mimeType });
}

export interface XlsxSheetBuilder {
  appendRows: (rows: StoredRow[]) => void;
  finish: () => Promise<Blob>;
  getRowCount: () => number;
}

/**
 * Incremental OOXML `.xlsx` sheet builder that encodes each chunk of rows into
 * UTF-8 XML bytes as it arrives, avoiding full-dataset string concatenation on
 * large scrapes (20k-30k+ rows).
 */
export function createXlsxSheetBuilder(
  fields: FieldDef[],
  options: Pick<ExportFormatOptions, 'includeSourceUrl' | 'emptyValue'> & { sheetName?: string } = {}
): XlsxSheetBuilder {
  const includeSourceUrl = options.includeSourceUrl ?? true;
  const emptyValue = options.emptyValue ?? '';
  const sheetName = options.sheetName || 'Data';
  const visibleFields = getVisibleFields(fields);
  const headerNames = includeSourceUrl
    ? ['sourceUrl', ...visibleFields.map((f) => f.name)]
    : visibleFields.map((f) => f.name);

  const sheetChunks: Uint8Array[] = [
    textEncoder.encode(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
        formatWorksheetRow(1, headerNames, 1)
    )
  ];

  let dataRowCount = 0;

  return {
    appendRows(rows: StoredRow[]) {
      if (rows.length === 0) return;
      const xmlRows: string[] = [];
      for (const row of rows) {
        dataRowCount++;
        const values = visibleFields.map((field) => {
          const val = resolveFieldValue(row.data, field, fields, row.sourceUrl);
          return val === undefined || val === '' ? emptyValue : val;
        });
        const full = includeSourceUrl ? [row.sourceUrl, ...values] : values;
        xmlRows.push(formatWorksheetRow(dataRowCount + 1, full));
      }
      sheetChunks.push(textEncoder.encode(xmlRows.join('')));
    },
    getRowCount() {
      return dataRowCount;
    },
    async finish(): Promise<Blob> {
      sheetChunks.push(textEncoder.encode('</sheetData></worksheet>'));
      return buildZipBlob(
        [
          { name: '[Content_Types].xml', chunks: [textEncoder.encode(contentTypesXml())] },
          { name: '_rels/.rels', chunks: [textEncoder.encode(rootRelsXml())] },
          { name: 'xl/workbook.xml', chunks: [textEncoder.encode(workbookXml(sheetName))] },
          { name: 'xl/_rels/workbook.xml.rels', chunks: [textEncoder.encode(workbookRelsXml())] },
          { name: 'xl/styles.xml', chunks: [textEncoder.encode(stylesXml())] },
          { name: 'xl/worksheets/sheet1.xml', chunks: sheetChunks }
        ],
        XLSX_MIME_TYPE
      );
    }
  };
}

export async function buildXlsxBlob(
  rows: StoredRow[],
  fields: FieldDef[],
  options: Pick<ExportFormatOptions, 'includeSourceUrl' | 'emptyValue'> & { sheetName?: string } = {}
): Promise<Blob> {
  const builder = createXlsxSheetBuilder(fields, options);
  builder.appendRows(rows);
  return builder.finish();
}
