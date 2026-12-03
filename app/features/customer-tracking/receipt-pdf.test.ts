import { describe, expect, it } from 'vitest';
import type { ParcelReceipt } from './contracts';
import {
  RECEIPT_PDF_LAYOUT,
  renderReceiptPdfWithLayout,
  type ReceiptTextBox,
} from './receipt-pdf';

function createSampleReceipt(
  overrides: Partial<ParcelReceipt> = {},
): ParcelReceipt {
  return {
    receiptNumber: 'RCP-TRK-1EA9C5892E2001FF98CE6887BB4E1B2E',
    parcelId: 'parcel-uuid-1',
    trackingNumber: 'TRK-1EA9C5892E2001FF98CE6887BB4E1B2E',
    status: 'Delivered',
    createdAt: '2026-12-03T19:22:34Z',
    deliveredAt: '2026-12-03T19:32:34Z',
    pickupAddress: {
      street: '123 Main St',
      city: 'Colombo',
      postalCode: '00100',
      zoneId: 'zone-1',
    },
    deliveryAddress: {
      street: '456 Galle Rd',
      city: 'Colombo',
      postalCode: '00300',
      zoneId: 'zone-2',
    },
    recipient: {
      name: 'Jane Doe',
      phoneNumber: '+94771234567',
    },
    packageDetails: {
      weightKg: 1.5,
      size: 'Small',
    },
    baseFee: 450,
    weightFee: 50,
    total: 500,
    currency: 'LKR',
    pricingVersion: 'LK-2026-11',
    calculatedAt: '2026-12-03T19:22:34Z',
    ...overrides,
  };
}

function assertValidPdfStructure(bytes: Uint8Array) {
  const text = new TextDecoder('ascii').decode(bytes);
  expect(text.startsWith('%PDF-1.4\n')).toBe(true);
  expect(text).toContain('xref\n');
  expect(text).toContain('trailer\n');
  expect(text).toContain('%%EOF');
}

function assertNoBoundsViolationOrOverlap(boxes: readonly ReceiptTextBox[]) {
  const tolerance = 0.5;

  for (const box of boxes) {
    expect(
      box.left,
      `Box "${box.text}" on page ${box.page} overflowed left margin`,
    ).toBeGreaterThanOrEqual(RECEIPT_PDF_LAYOUT.marginX - tolerance);
    expect(
      box.right,
      `Box "${box.text}" on page ${box.page} overflowed right margin`,
    ).toBeLessThanOrEqual(RECEIPT_PDF_LAYOUT.rightEdge + tolerance);
    expect(
      box.bottom,
      `Box "${box.text}" on page ${box.page} overflowed bottom margin`,
    ).toBeLessThanOrEqual(
      RECEIPT_PDF_LAYOUT.pageHeight - RECEIPT_PDF_LAYOUT.bottomMargin + 16,
    );
  }

  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      if (a.page !== b.page) continue;

      const horizontalOverlap =
        a.left < b.right - tolerance && b.left < a.right - tolerance;
      const verticalOverlap =
        a.top < b.bottom - tolerance && b.top < a.bottom - tolerance;

      expect(
        horizontalOverlap && verticalOverlap,
        `Overlap on page ${a.page}: "${a.text}" [${a.left.toFixed(1)},${a.top.toFixed(1)},${a.right.toFixed(1)},${a.bottom.toFixed(1)}] intersects "${b.text}" [${b.left.toFixed(1)},${b.top.toFixed(1)},${b.right.toFixed(1)},${b.bottom.toFixed(1)}]`,
      ).toBe(false);
    }
  }
}

describe('Client-side Receipt PDF Renderer', () => {
  it('generates a valid PDF with no overlaps for long pickup and delivery addresses', () => {
    const receipt = createSampleReceipt({
      pickupAddress: {
        street:
          '377/C,First Lane ,Ihala Hanwella,Hanwella., No. 71 A, Padukka Road, Near Central Bus Stand, Hanwella',
        city: 'Hanwella',
        postalCode: '10650',
        zoneId: 'zone-1',
      },
      deliveryAddress: {
        street:
          'Department of Computer Science & Engineering, University of Moratuwa, Bandaranayake Mawatha, Katubedda, Moratuwa',
        city: 'Moratuwa',
        postalCode: '10400',
        zoneId: 'zone-2',
      },
      recipient: {
        name: 'Nehan Wijayagunarathna Samarasinghe',
        phoneNumber: '0757076608',
      },
      pricingVersion: 'LK-2026-11-EXPRESS-METRO',
      baseFee: 12350,
      weightFee: 4360,
      total: 16710,
    });

    const { bytes, boxes } = renderReceiptPdfWithLayout(receipt);

    assertValidPdfStructure(bytes);
    assertNoBoundsViolationOrOverlap(boxes);

    const leftColumnMaxRight =
      RECEIPT_PDF_LAYOUT.marginX +
      (RECEIPT_PDF_LAYOUT.contentWidth - RECEIPT_PDF_LAYOUT.columnGap) / 2 +
      0.5;
    const pickupLines = boxes.filter(
      (b) => b.text.includes('377/C') || b.text.includes('Padukka'),
    );
    expect(pickupLines.length).toBeGreaterThanOrEqual(2);
    for (const line of pickupLines) {
      expect(line.right).toBeLessThanOrEqual(leftColumnMaxRight);
    }
  });

  it('wraps unbroken comma/token addresses without spaces strictly within column bounds', () => {
    const unbroken =
      '377/C,FirstLane,IhalaHanwella,Hanwella.,No.71A,PadukkaRoad,SuperLongUnbrokenLandmarkIdentifier1234567890ABCDEFGHIJKLMNOP';
    const receipt = createSampleReceipt({
      pickupAddress: {
        street: unbroken,
        city: 'Hanwella',
        postalCode: '10650',
        zoneId: 'zone-1',
      },
      deliveryAddress: {
        street: unbroken,
        city: 'Moratuwa',
        postalCode: '10400',
        zoneId: 'zone-2',
      },
    });

    const { bytes, boxes } = renderReceiptPdfWithLayout(receipt);

    assertValidPdfStructure(bytes);
    assertNoBoundsViolationOrOverlap(boxes);
  });

  it('paginates very tall addresses onto continuation pages without clipping', () => {
    const hugeAddress = Array.from(
      { length: 55 },
      (_, idx) =>
        `Building Wing ${idx + 1}, Level ${idx + 1}, Industrial Park, Colombo District`,
    ).join('\n');

    const receipt = createSampleReceipt({
      pickupAddress: {
        street: hugeAddress,
        city: 'Colombo',
        postalCode: '00100',
        zoneId: 'zone-1',
      },
    });

    const { bytes, boxes } = renderReceiptPdfWithLayout(receipt);

    assertValidPdfStructure(bytes);
    expect(Math.max(...boxes.map((b) => b.page))).toBeGreaterThanOrEqual(2);
    assertNoBoundsViolationOrOverlap(boxes);
  });
});
