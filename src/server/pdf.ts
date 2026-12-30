import type { Clause } from "@/core/contract-reading";
import { type BillDocument, billText } from "@/core/purchasing";

const WIDTH = 612;
const HEIGHT = 792;
const MARGIN = 72;
/** Helvetica at 11 points fits about this many letters on a line. */
const LETTERS = 82;

interface PdfLine {
  text: string;
  bold?: boolean;
  gap: number;
}

/** Makes a one-page PDF of a sample contract. */
export function contractPdf(customer: string, clauses: readonly Clause[]): Buffer {
  const lines: PdfLine[] = [
    { text: "SOFTWARE SERVICES AGREEMENT", bold: true, gap: 0 },
    { text: `Between Harborline and ${customer}`, gap: 20 },
    { text: "This is a sample contract for a demo. Both companies are invented.", gap: 16 },
  ];
  for (const { number, text } of clauses) {
    wrap(text).forEach((part, i) => {
      lines.push({ text: `${i === 0 ? number : "     "}  ${part}`, gap: i === 0 ? 26 : 15 });
    });
  }
  lines.push({ text: `Signed for Harborline and for ${customer}`, gap: 44 });
  return makePdf(lines);
}

/** Makes a one-page PDF of a sample bill. */
export function billPdf(bill: BillDocument): Buffer {
  const lines: PdfLine[] = [
    { text: bill.vendor.toUpperCase(), bold: true, gap: 0 },
    { text: "This is a sample bill for a demo. Both companies are invented.", gap: 20 },
  ];
  for (const text of billText(bill)) {
    wrap(text).forEach((part, i) => {
      lines.push({ text: part, gap: i === 0 ? 26 : 15 });
    });
  }
  return makePdf(lines);
}

/** Writes lines of text on one page. It uses a font that every reader has. */
function makePdf(lines: readonly PdfLine[]): Buffer {
  let y = HEIGHT - MARGIN;
  const content = lines
    .map(({ bold, gap, text }) => {
      y -= gap;
      return `BT /${bold ? "F2" : "F1"} ${bold ? 14 : 11} Tf ${MARGIN} ${y} Td (${escapeText(text)}) Tj ET`;
    })
    .join("\n");
  const font = (name: string) =>
    `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${WIDTH} ${HEIGHT}] /Contents 4 0 R ` +
      "/Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`,
    font("Helvetica"),
    font("Helvetica-Bold"),
  ];
  let file = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const offset = file.length;
    file += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const table = offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  const start = file.length;
  file +=
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${table}` +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(file, "latin1");
}

const escapeText = (text: string) => text.replace(/[\\()]/g, "\\$&");

function wrap(text: string): string[] {
  const lines = [""];
  for (const word of text.split(" ")) {
    const last = lines.length - 1;
    const line = lines[last] ? `${lines[last]} ${word}` : word;
    if (line.length > LETTERS) lines.push(word);
    else lines[last] = line;
  }
  return lines;
}
