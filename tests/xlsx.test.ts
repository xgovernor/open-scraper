import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { FieldDef, StoredRow } from '../shared/types';
import {
  XLSX_MIME_TYPE,
  buildXlsxBlob,
  columnLetter,
  crc32,
  createXlsxSheetBuilder,
  escapeXmlText
} from '../storage/xlsx';

interface ParsedZipEntry {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  content: Uint8Array;
}

function parseZip(bytes: Uint8Array): Map<string, ParsedZipEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();

  // Locate EOCD record (no zip comment -> last 22 bytes)
  const eocdOffset = bytes.byteLength - 22;
  expect(view.getUint32(eocdOffset, true)).toBe(0x06054b50);
  const entryCount = view.getUint16(eocdOffset + 10, true);
  const centralSize = view.getUint32(eocdOffset + 12, true);
  const centralOffset = view.getUint32(eocdOffset + 16, true);
  expect(centralOffset + centralSize).toBe(eocdOffset);

  const entries = new Map<string, ParsedZipEntry>();
  let cursor = centralOffset;
  for (let i = 0; i < entryCount; i++) {
    expect(view.getUint32(cursor, true)).toBe(0x02014b50);
    const method = view.getUint16(cursor + 10, true);
    const crc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));

    // Verify local file header matches central directory
    expect(view.getUint32(localOffset, true)).toBe(0x04034b50);
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const rawData = bytes.subarray(dataStart, dataStart + compressedSize);

    let content: Uint8Array;
    if (method === 0) {
      content = rawData;
    } else if (method === 8) {
      content = new Uint8Array(inflateRawSync(rawData));
    } else {
      throw new Error(`Unexpected ZIP compression method: ${method}`);
    }

    expect(content.byteLength).toBe(uncompressedSize);
    expect(crc32(content)).toBe(crc);

    entries.set(name, { name, method, crc, compressedSize, uncompressedSize, content });
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  expect(cursor).toBe(eocdOffset);
  return entries;
}

const sampleFields: FieldDef[] = [
  { id: 'f_name', name: 'Name', kind: 'text', selector: '.name' },
  { id: 'f_note', name: 'Note', kind: 'text', selector: '.note' }
];

function makeRow(idx: number, data: Record<string, string>): StoredRow {
  return {
    sessionId: 'sess-1',
    pageIndex: 1,
    sourceUrl: `https://example.com/page/${idx}`,
    fingerprint: `fp_${idx}`,
    dedupeKey: null,
    data,
    createdAt: '2026-01-01T00:00:00.000Z'
  };
}

describe('OOXML .xlsx export generator', () => {
  it('computes Excel column letters accurately across single and multi-letter boundaries', () => {
    expect(columnLetter(0)).toBe('A');
    expect(columnLetter(25)).toBe('Z');
    expect(columnLetter(26)).toBe('AA');
    expect(columnLetter(27)).toBe('AB');
    expect(columnLetter(701)).toBe('ZZ');
    expect(columnLetter(702)).toBe('AAA');
  });

  it('escapes XML entities and strips illegal XML 1.0 control characters', () => {
    const input = 'A & B <tag> "quote" \'single\'\u0000\u0008\u001F\t\nOK';
    expect(escapeXmlText(input)).toBe('A &amp; B &lt;tag&gt; &quot;quote&quot; &apos;single&apos;\t\nOK');
  });

  it('builds a valid OOXML ZIP archive with inline strings, Unicode, formula safety, and style headers', async () => {
    const rows = [
      makeRow(1, { f_name: 'ঢাকা মেডিকেল', f_note: '=SUM(A1:A2) & <test>' }),
      makeRow(2, { f_name: '  Spaced  ', f_note: '' })
    ];

    const blob = await buildXlsxBlob(rows, sampleFields, {
      includeSourceUrl: true,
      emptyValue: 'N/A',
      sheetName: 'Report: [2026]/Q1*?'
    });

    expect(blob.type).toBe(XLSX_MIME_TYPE);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const entries = parseZip(bytes);

    expect([...entries.keys()].sort()).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/workbook.xml',
      'xl/worksheets/sheet1.xml'
    ]);

    const decoder = new TextDecoder();
    const workbookXml = decoder.decode(entries.get('xl/workbook.xml')!.content);
    expect(workbookXml).toContain('name="Report 2026 Q1"');

    const sheetXml = decoder.decode(entries.get('xl/worksheets/sheet1.xml')!.content);
    // Styled header row
    expect(sheetXml).toContain('<c r="A1" s="1" t="inlineStr"><is><t>sourceUrl</t></is></c>');
    expect(sheetXml).toContain('<c r="B1" s="1" t="inlineStr"><is><t>Name</t></is></c>');
    expect(sheetXml).toContain('<c r="C1" s="1" t="inlineStr"><is><t>Note</t></is></c>');
    // Unicode & formula stored literally as inlineStr
    expect(sheetXml).toContain('<c r="B2" t="inlineStr"><is><t>ঢাকা মেডিকেল</t></is></c>');
    expect(sheetXml).toContain('<c r="C2" t="inlineStr"><is><t>=SUM(A1:A2) &amp; &lt;test&gt;</t></is></c>');
    // Whitespace preserved & emptyValue applied
    expect(sheetXml).toContain('<c r="B3" t="inlineStr"><is><t xml:space="preserve">  Spaced  </t></is></c>');
    expect(sheetXml).toContain('<c r="C3" t="inlineStr"><is><t>N/A</t></is></c>');
  });

  it('streams chunks incrementally via createXlsxSheetBuilder without sourceUrl when disabled', async () => {
    const builder = createXlsxSheetBuilder(sampleFields, { includeSourceUrl: false, sheetName: 'Chunked' });
    builder.appendRows([makeRow(1, { f_name: 'Row 1', f_note: 'First' })]);
    builder.appendRows([]);
    builder.appendRows([makeRow(2, { f_name: 'Row 2', f_note: 'Second' })]);
    expect(builder.getRowCount()).toBe(2);

    const blob = await builder.finish();
    const entries = parseZip(new Uint8Array(await blob.arrayBuffer()));
    const sheetXml = new TextDecoder().decode(entries.get('xl/worksheets/sheet1.xml')!.content);

    expect(sheetXml).not.toContain('sourceUrl');
    expect(sheetXml).toContain('<c r="A1" s="1" t="inlineStr"><is><t>Name</t></is></c>');
    expect(sheetXml).toContain('<c r="A2" t="inlineStr"><is><t>Row 1</t></is></c>');
    expect(sheetXml).toContain('<c r="B3" t="inlineStr"><is><t>Second</t></is></c>');
  });
});
