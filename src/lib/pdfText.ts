import { placeText, type PlacedText } from './parseForm';

/**
 * The text of a PDF, page by page, for the readers in parseBiometric.ts and
 * parseForm.ts.
 *
 * pdf.js is loaded only when someone actually picks a file — it is most of
 * the bundle, and the paste and type-it-in paths never need it. The legacy
 * build is used because it runs on the older browsers office PCs keep.
 */
export async function pdfPages(data: ArrayBuffer): Promise<PlacedText[][]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { default: workerUrl } = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

  const task = pdfjs.getDocument({ data: new Uint8Array(data) });
  const doc = await task.promise;
  try {
    const pages: PlacedText[][] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const top = page.view[3];
      pages.push(content.items.flatMap((item) => ('str' in item ? [placeText(item, top)] : [])));
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

/** Just the strings, in content order — all the biometric report needs. */
export async function pdfTextItems(data: ArrayBuffer): Promise<string[]> {
  return (await pdfPages(data)).flat().map((item) => item.str);
}
