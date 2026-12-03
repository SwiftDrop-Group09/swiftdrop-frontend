import type { NormalizedAddress, ParcelReceipt } from './contracts';

export const RECEIPT_PDF_LAYOUT = {
  pageWidth: 595,
  pageHeight: 842,
  marginX: 40,
  rightEdge: 555,
  contentWidth: 515,
  topMarginContinuation: 56,
  bottomMargin: 48,
  maxContentY: 794,
  columnGap: 24,
  detailColumnGap: 16,
  inlineGap: 16,
  bodyLineHeight: 14.5,
  titleLineHeight: 18,
} as const;

export type ReceiptTextBox = {
  page: number;
  text: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
};

type FontKey = 'F1' | 'F2';

type StyledLine = {
  text: string;
  fontSize: number;
  bold: boolean;
  color: string;
  lineHeight: number;
};

type ColumnSpec = {
  x: number;
  lines: readonly StyledLine[];
};

// Standard Adobe AFM glyph widths (1/1000 em) for ASCII 32..126.
const HELVETICA_WIDTHS: readonly number[] = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278,
  278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584,
  584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556,
  833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278,
  278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222,
  500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500,
  500, 334, 260, 334, 584,
];

const HELVETICA_BOLD_WIDTHS: readonly number[] = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278,
  278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584,
  584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611,
  833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333,
  278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278,
  556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556,
  500, 389, 280, 389, 584,
];

// Slight safety margin so font substitution in different PDF viewers never clips or overlaps.
const WIDTH_SAFETY_FACTOR = 1.04;

const COLORS = {
  headerBg: '0.059 0.090 0.165',
  white: '1 1 1',
  mutedLight: '0.796 0.835 0.882',
  dark: '0.059 0.090 0.165',
  muted: '0.392 0.455 0.545',
  line: '0.886 0.910 0.941',
} as const;

export function sanitizePdfText(input: string): string {
  return input
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2192/g, '->')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ')
    .replace(/[^\x20-\x7E\n]/g, ' ');
}

function escapePdfLiteral(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

export function measurePdfText(
  text: string,
  fontSize: number,
  bold: boolean,
): number {
  if (!text) return 0;
  const table = bold ? HELVETICA_BOLD_WIDTHS : HELVETICA_WIDTHS;
  let total = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const glyphWidth =
      code >= 32 && code <= 126 ? (table[code - 32] ?? 556) : 556;
    total += glyphWidth;
  }
  return (total / 1000) * fontSize * WIDTH_SAFETY_FACTOR;
}

function splitAfterBreakablePunctuation(token: string): string[] {
  const segments: string[] = [];
  let start = 0;
  for (let i = 0; i < token.length; i++) {
    const ch = token[i];
    if (ch === ',' || ch === '/' || ch === '-' || ch === ';') {
      segments.push(token.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < token.length) {
    segments.push(token.slice(start));
  }
  return segments;
}

function appendOversizedWord(
  word: string,
  fontSize: number,
  bold: boolean,
  maxWidth: number,
  completed: string[],
): string {
  const segments = splitAfterBreakablePunctuation(word);
  let current = '';

  for (const segment of segments) {
    if (
      current.length > 0 &&
      measurePdfText(current + segment, fontSize, bold) <= maxWidth
    ) {
      current += segment;
      continue;
    }

    if (current.length > 0) {
      completed.push(current);
      current = '';
    }

    if (measurePdfText(segment, fontSize, bold) <= maxWidth) {
      current = segment;
      continue;
    }

    // Hard-break ultra-long unbroken tokens character-by-character so nothing overflows.
    for (const ch of segment) {
      const next = current + ch;
      if (
        current.length > 0 &&
        measurePdfText(next, fontSize, bold) > maxWidth
      ) {
        completed.push(current);
        current = ch;
      } else {
        current = next;
      }
    }
  }

  return current;
}

export function wrapPdfText(
  rawText: string | null | undefined,
  fontSize: number,
  bold: boolean,
  maxWidth: number,
): string[] {
  if (!rawText) return [];
  const sanitized = sanitizePdfText(rawText).replace(/\r\n/g, '\n');
  if (!sanitized.trim()) return [];
  if (maxWidth <= 0) return [sanitized.trim()];

  const result: string[] = [];
  const paragraphs = sanitized.split('\n');

  for (const rawParagraph of paragraphs) {
    const paragraph = rawParagraph.trim();
    if (!paragraph) continue;

    const words = paragraph.split(/\s+/).filter(Boolean);
    let currentLine = '';

    for (const word of words) {
      if (!currentLine) {
        if (measurePdfText(word, fontSize, bold) <= maxWidth) {
          currentLine = word;
        } else {
          currentLine = appendOversizedWord(
            word,
            fontSize,
            bold,
            maxWidth,
            result,
          );
        }
        continue;
      }

      const candidate = `${currentLine} ${word}`;
      if (measurePdfText(candidate, fontSize, bold) <= maxWidth) {
        currentLine = candidate;
      } else {
        result.push(currentLine);
        if (measurePdfText(word, fontSize, bold) <= maxWidth) {
          currentLine = word;
        } else {
          currentLine = appendOversizedWord(
            word,
            fontSize,
            bold,
            maxWidth,
            result,
          );
        }
      }
    }

    if (currentLine) {
      result.push(currentLine);
    }
  }

  return result;
}

function formatUtcTimestamp(iso: string | null | undefined): string {
  if (!iso) return '-';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return sanitizePdfText(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${parsed.getUTCFullYear()}-${pad(parsed.getUTCMonth() + 1)}-${pad(parsed.getUTCDate())} ${pad(parsed.getUTCHours())}:${pad(parsed.getUTCMinutes())}:${pad(parsed.getUTCSeconds())} UTC`;
}

function formatCityPostal(address: NormalizedAddress): string {
  const city = address.city?.trim() ?? '';
  const postal = address.postalCode?.trim() ?? '';
  if (!city) return postal;
  if (!postal) return city;
  return `${city}, ${postal}`;
}

function formatAmount(currency: string, amount: number): string {
  const safeCurrency = currency?.trim() || 'LKR';
  return `${safeCurrency} ${Number(amount).toFixed(2)}`;
}

function toPdfY(topY: number): number {
  return RECEIPT_PDF_LAYOUT.pageHeight - topY;
}

function num(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function buildPdfDocument(pageStreams: readonly string[]): Uint8Array {
  const encoder = new TextEncoder();
  const objects: string[] = [];

  // 1: Catalog, 2: Pages, 3: Helvetica, 4: Helvetica-Bold
  const pageObjectIds: number[] = [];
  for (let i = 0; i < pageStreams.length; i++) {
    pageObjectIds.push(5 + i * 2);
  }

  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push(
    `<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjectIds.length} >>`,
  );
  objects.push(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  );
  objects.push(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  );

  for (let i = 0; i < pageStreams.length; i++) {
    const contentStream = pageStreams[i]!;
    const contentByteLength = encoder.encode(contentStream).length;
    const contentObjId = 5 + i * 2 + 1;

    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${RECEIPT_PDF_LAYOUT.pageWidth} ${RECEIPT_PDF_LAYOUT.pageHeight}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjId} 0 R >>`,
    );
    objects.push(
      `<< /Length ${contentByteLength} >>\nstream\n${contentStream}\nendstream`,
    );
  }

  const header = '%PDF-1.4\n';
  const chunks: string[] = [header];
  const offsets: number[] = [0];
  let byteOffset = encoder.encode(header).length;

  for (let i = 0; i < objects.length; i++) {
    offsets.push(byteOffset);
    const body = `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
    chunks.push(body);
    byteOffset += encoder.encode(body).length;
  }

  const xrefOffset = byteOffset;
  chunks.push(`xref\n0 ${objects.length + 1}\n`);
  chunks.push('0000000000 65535 f \n');
  for (let i = 1; i < offsets.length; i++) {
    chunks.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }

  chunks.push(
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );

  return encoder.encode(chunks.join(''));
}

export function renderReceiptPdfWithLayout(receipt: ParcelReceipt): {
  bytes: Uint8Array;
  boxes: ReceiptTextBox[];
} {
  const {
    pageWidth,
    marginX,
    rightEdge,
    contentWidth,
    topMarginContinuation,
    maxContentY,
    columnGap,
    detailColumnGap,
    inlineGap,
    bodyLineHeight,
    titleLineHeight,
  } = RECEIPT_PDF_LAYOUT;

  const pageCommands: string[][] = [[]];
  const boxes: ReceiptTextBox[] = [];
  let pageNumber = 1;
  let y = 126;

  const currentCommands = () => pageCommands[pageNumber - 1]!;

  const startNewPage = () => {
    pageNumber += 1;
    pageCommands.push([]);
    y = topMarginContinuation;
  };

  const ensureSpace = (requiredHeight: number) => {
    if (y + requiredHeight > maxContentY && y > topMarginContinuation) {
      startNewPage();
    }
  };

  const drawText = (
    rawText: string,
    x: number,
    baselineY: number,
    fontSize: number,
    bold: boolean,
    color: string,
    align: 'left' | 'right' = 'left',
  ) => {
    const text = sanitizePdfText(rawText);
    if (!text) return;

    const width = measurePdfText(text, fontSize, bold);
    const left = align === 'right' ? x - width : x;
    const fontKey: FontKey = bold ? 'F2' : 'F1';
    const pdfY = toPdfY(baselineY);

    currentCommands().push(
      `BT /${fontKey} ${num(fontSize)} Tf ${color} rg 1 0 0 1 ${num(left)} ${num(pdfY)} Tm (${escapePdfLiteral(text)}) Tj ET`,
    );

    boxes.push({
      page: pageNumber,
      text,
      left,
      top: baselineY - fontSize * 0.85,
      right: left + width,
      bottom: baselineY + fontSize * 0.2,
    });
  };

  const drawDivider = (spaceBefore = 10, spaceAfter = 22) => {
    y += spaceBefore;
    ensureSpace(spaceAfter + 20);
    const pdfY = toPdfY(y);
    currentCommands().push(
      `${COLORS.line} RG 1 w ${num(marginX)} ${num(pdfY)} m ${num(rightEdge)} ${num(pdfY)} l S`,
    );
    y += spaceAfter;
  };

  const drawWrapped = (
    text: string | null | undefined,
    x: number,
    maxWidth: number,
    fontSize: number,
    bold: boolean,
    color: string,
    lineHeight: number,
  ) => {
    const lines = wrapPdfText(text, fontSize, bold, maxWidth);
    for (const line of lines) {
      ensureSpace(lineHeight);
      drawText(line, x, y, fontSize, bold, color, 'left');
      y += lineHeight;
    }
  };

  const drawLeftRightRow = (
    leftText: string,
    leftSize: number,
    leftBold: boolean,
    leftColor: string,
    rightText: string | null,
    rightSize: number,
    rightBold: boolean,
    rightColor: string,
    lineHeight: number,
  ) => {
    if (!rightText?.trim()) {
      drawWrapped(
        leftText,
        marginX,
        contentWidth,
        leftSize,
        leftBold,
        leftColor,
        lineHeight,
      );
      return;
    }

    const cleanRight = sanitizePdfText(rightText);
    const rightWidth = measurePdfText(cleanRight, rightSize, rightBold);
    const availableLeft = contentWidth - rightWidth - inlineGap;

    if (availableLeft >= contentWidth * 0.4) {
      const leftLines = wrapPdfText(
        leftText,
        leftSize,
        leftBold,
        availableLeft,
      );
      const rowCount = Math.max(leftLines.length, 1);
      ensureSpace(rowCount * lineHeight);
      for (let i = 0; i < rowCount; i++) {
        if (i < leftLines.length) {
          drawText(leftLines[i]!, marginX, y, leftSize, leftBold, leftColor);
        }
        if (i === 0) {
          drawText(
            cleanRight,
            rightEdge,
            y,
            rightSize,
            rightBold,
            rightColor,
            'right',
          );
        }
        y += lineHeight;
      }
    } else {
      drawWrapped(
        leftText,
        marginX,
        contentWidth,
        leftSize,
        leftBold,
        leftColor,
        lineHeight,
      );
      drawWrapped(
        cleanRight,
        marginX,
        contentWidth,
        rightSize,
        rightBold,
        rightColor,
        lineHeight,
      );
    }
  };

  const drawMultiColumnRows = (columns: readonly ColumnSpec[]) => {
    const maxRows = Math.max(0, ...columns.map((c) => c.lines.length));
    let estimatedHeight = 0;

    for (let r = 0; r < maxRows; r++) {
      let rowH = 0;
      for (const col of columns) {
        const line = col.lines[r];
        if (line && line.lineHeight > rowH) {
          rowH = line.lineHeight;
        }
      }
      estimatedHeight += rowH;
    }

    if (estimatedHeight <= maxContentY - topMarginContinuation) {
      ensureSpace(estimatedHeight);
    }

    for (let r = 0; r < maxRows; r++) {
      let rowHeight: number = bodyLineHeight;
      for (const col of columns) {
        const line = col.lines[r];
        if (line && line.lineHeight > rowHeight) {
          rowHeight = line.lineHeight;
        }
      }

      ensureSpace(rowHeight);
      for (const col of columns) {
        const item = col.lines[r];
        if (item) {
          drawText(item.text, col.x, y, item.fontSize, item.bold, item.color);
        }
      }
      y += rowHeight;
    }
  };

  const addWrappedLines = (
    target: StyledLine[],
    text: string | null | undefined,
    maxWidth: number,
    fontSize: number,
    bold: boolean,
    color: string,
    lineHeight: number,
  ) => {
    for (const line of wrapPdfText(text, fontSize, bold, maxWidth)) {
      target.push({ text: line, fontSize, bold, color, lineHeight });
    }
  };

  // Header Banner (0..96pt from top)
  const bannerHeight = 96;
  currentCommands().push(
    `${COLORS.headerBg} rg 0 ${num(RECEIPT_PDF_LAYOUT.pageHeight - bannerHeight)} ${num(pageWidth)} ${num(bannerHeight)} re f`,
  );
  drawText('SwiftDrop', marginX, 48, 24, true, COLORS.white);
  drawText(
    'Official Delivery Receipt',
    marginX,
    70,
    11,
    false,
    COLORS.mutedLight,
  );

  // 1. Receipt Reference & Metadata
  drawText('Receipt Reference:', marginX, y, 10, true, COLORS.muted);
  y += 18;
  drawWrapped(
    receipt.receiptNumber,
    marginX,
    contentWidth,
    14,
    true,
    COLORS.dark,
    titleLineHeight,
  );
  y += 4;

  drawLeftRightRow(
    `Tracking Number: ${receipt.trackingNumber}`,
    10,
    false,
    COLORS.muted,
    `Status: ${receipt.status}`,
    10,
    true,
    COLORS.dark,
    16,
  );

  drawLeftRightRow(
    `Booked (UTC): ${formatUtcTimestamp(receipt.createdAt)}`,
    10,
    false,
    COLORS.muted,
    receipt.deliveredAt
      ? `Delivered (UTC): ${formatUtcTimestamp(receipt.deliveredAt)}`
      : null,
    10,
    false,
    COLORS.muted,
    16,
  );

  drawDivider();

  // 2. Pickup & Delivery Addresses (Two Balanced Wrapped Columns)
  const addressColWidth = (contentWidth - columnGap) / 2;
  const rightColX = marginX + addressColWidth + columnGap;

  const pickupLines: StyledLine[] = [
    {
      text: 'PICKUP ADDRESS',
      fontSize: 10,
      bold: true,
      color: COLORS.muted,
      lineHeight: 16,
    },
  ];
  addWrappedLines(
    pickupLines,
    receipt.pickupAddress.street,
    addressColWidth,
    10,
    false,
    COLORS.dark,
    bodyLineHeight,
  );
  addWrappedLines(
    pickupLines,
    formatCityPostal(receipt.pickupAddress),
    addressColWidth,
    10,
    false,
    COLORS.dark,
    bodyLineHeight,
  );

  const deliveryLines: StyledLine[] = [
    {
      text: 'DELIVERY ADDRESS & RECIPIENT',
      fontSize: 10,
      bold: true,
      color: COLORS.muted,
      lineHeight: 16,
    },
  ];
  addWrappedLines(
    deliveryLines,
    receipt.recipient.name,
    addressColWidth,
    10,
    true,
    COLORS.dark,
    bodyLineHeight,
  );
  addWrappedLines(
    deliveryLines,
    receipt.recipient.phoneNumber,
    addressColWidth,
    10,
    false,
    COLORS.muted,
    bodyLineHeight,
  );
  addWrappedLines(
    deliveryLines,
    receipt.deliveryAddress.street,
    addressColWidth,
    10,
    false,
    COLORS.dark,
    bodyLineHeight,
  );
  addWrappedLines(
    deliveryLines,
    formatCityPostal(receipt.deliveryAddress),
    addressColWidth,
    10,
    false,
    COLORS.dark,
    bodyLineHeight,
  );

  drawMultiColumnRows([
    { x: marginX, lines: pickupLines },
    { x: rightColX, lines: deliveryLines },
  ]);

  drawDivider();

  // 3. Parcel Details (Three Wrapped Columns)
  ensureSpace(36);
  drawText('PARCEL DETAILS', marginX, y, 10, true, COLORS.muted);
  y += 16;

  const detailColWidth = (contentWidth - 2 * detailColumnGap) / 3;
  const detailCol1: StyledLine[] = [];
  const detailCol2: StyledLine[] = [];
  const detailCol3: StyledLine[] = [];

  addWrappedLines(
    detailCol1,
    `Size Tier: ${receipt.packageDetails.size}`,
    detailColWidth,
    10,
    false,
    COLORS.dark,
    bodyLineHeight,
  );
  addWrappedLines(
    detailCol2,
    `Weight: ${Number(receipt.packageDetails.weightKg).toFixed(2)} kg`,
    detailColWidth,
    10,
    false,
    COLORS.dark,
    bodyLineHeight,
  );
  addWrappedLines(
    detailCol3,
    `Pricing Version: ${receipt.pricingVersion}`,
    detailColWidth,
    10,
    false,
    COLORS.muted,
    bodyLineHeight,
  );

  drawMultiColumnRows([
    { x: marginX, lines: detailCol1 },
    { x: marginX + detailColWidth + detailColumnGap, lines: detailCol2 },
    {
      x: marginX + 2 * (detailColWidth + detailColumnGap),
      lines: detailCol3,
    },
  ]);

  drawDivider(14, 22);

  // 4. Itemized Fee Breakdown (Right-aligned currency amounts)
  ensureSpace(90);
  drawText('ITEMIZED FEE BREAKDOWN', marginX, y, 10, true, COLORS.muted);
  y += 22;

  const drawFeeRow = (label: string, amount: number, bold = false) => {
    const fontSize = bold ? 14 : 10;
    const rowHeight = bold ? 24 : 18;
    const formatted = formatAmount(receipt.currency, amount);
    drawLeftRightRow(
      label,
      fontSize,
      bold,
      COLORS.dark,
      formatted,
      fontSize,
      bold,
      COLORS.dark,
      rowHeight,
    );
  };

  drawFeeRow('Base Delivery Fee', receipt.baseFee);
  drawFeeRow('Weight Surcharge', receipt.weightFee);
  drawDivider(4, 20);
  drawFeeRow('Total Charged', receipt.total, true);

  y += 16;
  drawWrapped(
    `Price Calculated: ${formatUtcTimestamp(receipt.calculatedAt)}`,
    marginX,
    contentWidth,
    10,
    false,
    COLORS.muted,
    bodyLineHeight,
  );

  const bytes = buildPdfDocument(pageCommands.map((cmds) => cmds.join('\n')));
  return { bytes, boxes };
}

export function buildReceiptPdfBlob(receipt: ParcelReceipt): Blob {
  const { bytes } = renderReceiptPdfWithLayout(receipt);
  const buffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  return new Blob([buffer], { type: 'application/pdf' });
}
