import { readFileSync } from 'node:fs';
import path from 'node:path';

import PDFDocument from 'pdfkit';

import type { ScannerRow } from '@/lib/scanner';
import {
  formatScannerTableValue,
  scannerColumnValue,
  type ScannerTableColumn,
} from '@/lib/scannerTable';

export type ScannerExportFormat = 'csv' | 'pdf';

export interface ScannerReportInput {
  rows: ScannerRow[];
  columns: ScannerTableColumn[];
  title: string;
  viewLabel: string;
  generatedAt: Date;
}

const fontRoot = path.join(process.cwd(), 'node_modules', 'dejavu-fonts-ttf');
const regularFontPath = path.join(fontRoot, 'ttf', 'DejaVuSans.ttf');
const boldFontPath = path.join(fontRoot, 'ttf', 'DejaVuSans-Bold.ttf');

/**
 * The two faces, read once at module load.
 *
 * registerFont() accepts a path, but pdfkit then does a synchronous readFileSync on it
 * (PDFFont.open), so passing paths re-read ~1.4 MB of TTF off disk and blocked the event
 * loop on *every* PDF export — inside a route that otherwise goes out of its way to yield.
 * Buffers are read once here and handed to pdfkit directly.
 */
const regularFontData = readFileSync(regularFontPath);
const boldFontData = readFileSync(boldFontPath);

const PDF_COLORS = {
  accent: '#2962ff',
  border: '#d9dce3',
  header: '#f0f1f3',
  ink: '#131722',
  muted: '#6a6d78',
  stripe: '#f8f9fb',
  white: '#ffffff',
} as const;

const columnHeading = (column: ScannerTableColumn) =>
  column.sublabel ? `${column.label} (${column.sublabel})` : column.label;

const sanitizeSpreadsheetText = (value: string) => {
  const firstCode = value.charCodeAt(0);
  let markerIndex = 0;
  while (markerIndex < value.length && value.charCodeAt(markerIndex) <= 32) markerIndex += 1;
  const firstNonWhitespace = value[markerIndex];
  const unsafe =
    firstCode === 9 ||
    firstCode === 10 ||
    firstCode === 13 ||
    (firstNonWhitespace !== undefined && '=+-@'.includes(firstNonWhitespace));
  return unsafe ? `'${value}` : value;
};

const escapeCsv = (value: string, sanitize = true) =>
  `"${(sanitize ? sanitizeSpreadsheetText(value) : value).replaceAll('"', '""')}"`;

const csvCellValue = (row: ScannerRow, column: ScannerTableColumn) => {
  const rawValue = scannerColumnValue(row, column);
  // The table prints U+2212 for minus; a spreadsheet reads only a hyphen-minus as a number.
  const formatted = formatScannerTableValue(row, column);
  const value = typeof rawValue === 'number' ? formatted.replace(/^\u2212/u, '-') : formatted;
  // Provider-originated strings stay untrusted even if a future formatter expects a number.
  // Numeric values may legitimately format with a leading +, so only raw strings (and headings)
  // receive formula hardening.
  const safeNumericDisplay =
    typeof rawValue === 'number' &&
    /^[-+]?(?:\d{1,3}(?:,\d{3})*|\d+)(?:\.\d+)?(?:%|(?:\s[A-Z0-9]{1,12})?)?$/u.test(value);
  return { sanitize: !safeNumericDisplay, value };
};

export const createScannerCsv = async (
  { rows, columns }: ScannerReportInput,
  signal?: AbortSignal,
) => {
  signal?.throwIfAborted();
  const lines = [columns.map((column) => escapeCsv(columnHeading(column))).join(',')];
  for (let index = 0; index < rows.length; index += 1) {
    signal?.throwIfAborted();
    const row = rows[index]!;
    lines.push(
      columns
        .map((column) => {
          const cell = csvCellValue(row, column);
          return escapeCsv(cell.value, cell.sanitize);
        })
        .join(','),
    );
    // Large CSVs are bounded, but yielding keeps the route cancellable and avoids monopolizing
    // the server event loop while formatting up to two million cells.
    if ((index + 1) % 100 === 0) {
      await new Promise<void>((resume) => setImmediate(resume));
    }
  }
  signal?.throwIfAborted();
  return `\uFEFF${lines.join('\r\n')}\r\n`;
};

const compactTimestamp = (date: Date) =>
  date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace('T', '-')
    .replace(/\.\d{3}Z$/, 'Z');

export const scannerExportFilename = (format: ScannerExportFormat, generatedAt: Date) =>
  `tradingvoo-scanner-${compactTimestamp(generatedAt)}.${format}`;

const reportTitle = (title: string) =>
  title === 'All markets' ? 'TradingVoo Scanner Results' : `TradingVoo Scanner - ${title}`;

const pdfCellValue = (row: ScannerRow, column: ScannerTableColumn) =>
  formatScannerTableValue(row, column).replaceAll('—', '-');

export const createScannerPdf = (
  input: ScannerReportInput,
  signal?: AbortSignal,
): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const document = new PDFDocument({
      autoFirstPage: true,
      compress: true,
      info: {
        Author: 'TradingVoo',
        Creator: 'TradingVoo Scanner',
        Subject: `${input.viewLabel} scanner results`,
        Title: reportTitle(input.title),
      },
      layout: 'landscape',
      margin: 0,
      size: 'A4',
    });
    const chunks: Buffer[] = [];
    document.on('data', (chunk: Buffer) => chunks.push(chunk));
    document.on('error', reject);
    document.on('end', () => resolve(Buffer.concat(chunks)));

    document.registerFont('ReportRegular', regularFontData);
    document.registerFont('ReportBold', boldFontData);

    const margin = 28;
    const pageWidth = document.page.width;
    const pageHeight = document.page.height;
    const contentWidth = pageWidth - margin * 2;
    const pageBottom = pageHeight - 29;
    const rowHeight = 15;
    const headerHeight = 18;
    const weights = input.columns.map((column) =>
      column.key === 'name' ? 1.8 : column.key === 'symbol' ? 1.15 : 1,
    );
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    const widths = weights.map((weight) => (contentWidth * weight) / totalWeight);
    let pageNumber = 1;
    let y = 0;

    const drawFooter = () => {
      document
        .strokeColor(PDF_COLORS.border)
        .lineWidth(0.4)
        .moveTo(margin, pageHeight - 22)
        .lineTo(pageWidth - margin, pageHeight - 22)
        .stroke();
      document
        .font('ReportRegular')
        .fontSize(6.5)
        .fillColor(PDF_COLORS.muted)
        .text(`Generated ${input.generatedAt.toISOString()}`, margin, pageHeight - 17, {
          lineBreak: false,
        });
      document.text(`Page ${pageNumber}`, pageWidth - margin - 70, pageHeight - 17, {
        align: 'right',
        lineBreak: false,
        width: 70,
      });
    };

    const drawPageHeading = (continued: boolean) => {
      document.fillColor(PDF_COLORS.accent).rect(0, 0, pageWidth, 5).fill();
      document
        .font('ReportBold')
        .fontSize(continued ? 9 : 15)
        .fillColor(PDF_COLORS.ink)
        .text(reportTitle(input.title), margin, continued ? 16 : 18, {
          ellipsis: true,
          lineBreak: false,
          width: contentWidth * 0.66,
        });
      document
        .font('ReportRegular')
        .fontSize(7)
        .fillColor(PDF_COLORS.muted)
        .text(
          `${input.rows.length.toLocaleString('en-US')} results · ${input.viewLabel} view`,
          pageWidth - margin - contentWidth * 0.32,
          continued ? 18 : 22,
          {
            align: 'right',
            lineBreak: false,
            width: contentWidth * 0.32,
          },
        );
      y = continued ? 38 : 48;
    };

    const drawTableHeader = () => {
      document.fillColor(PDF_COLORS.header).rect(margin, y, contentWidth, headerHeight).fill();
      let x = margin;
      input.columns.forEach((column, index) => {
        const width = widths[index];
        document
          .strokeColor(PDF_COLORS.border)
          .lineWidth(0.35)
          .rect(x, y, width, headerHeight)
          .stroke();
        document
          .font('ReportBold')
          .fontSize(6.2)
          .fillColor(PDF_COLORS.ink)
          .text(columnHeading(column), x + 3, y + 5, {
            ellipsis: true,
            height: headerHeight - 7,
            lineBreak: false,
            width: Math.max(1, width - 6),
          });
        x += width;
      });
      y += headerHeight;
    };

    const addPage = () => {
      drawFooter();
      document.addPage();
      pageNumber += 1;
      drawPageHeading(true);
      drawTableHeader();
    };

    const generate = async () => {
      try {
        signal?.throwIfAborted();
        drawPageHeading(false);
        drawTableHeader();
        for (let rowIndex = 0; rowIndex < input.rows.length; rowIndex += 1) {
          const row = input.rows[rowIndex]!;
          signal?.throwIfAborted();
          if (y + rowHeight > pageBottom) addPage();
          if (rowIndex % 2 === 1) {
            document.fillColor(PDF_COLORS.stripe).rect(margin, y, contentWidth, rowHeight).fill();
          }
          let x = margin;
          input.columns.forEach((column, columnIndex) => {
            const width = widths[columnIndex];
            document
              .strokeColor(PDF_COLORS.border)
              .lineWidth(0.25)
              .rect(x, y, width, rowHeight)
              .stroke();
            document
              .font('ReportRegular')
              .fontSize(6.1)
              .fillColor(PDF_COLORS.ink)
              .text(pdfCellValue(row, column), x + 3, y + 4, {
                ellipsis: true,
                height: rowHeight - 6,
                lineBreak: false,
                width: Math.max(1, width - 6),
              });
            x += width;
          });
          y += rowHeight;
          // Yield periodically so an abandoned request can cancel and other requests are served.
          if ((rowIndex + 1) % 100 === 0) {
            await new Promise<void>((resume) => setImmediate(resume));
          }
        }
        signal?.throwIfAborted();
        drawFooter();
        document.end();
      } catch (error) {
        const reportError = error instanceof Error ? error : new Error(String(error));
        document.destroy(reportError);
        reject(reportError);
      }
    };

    void generate();
  });
