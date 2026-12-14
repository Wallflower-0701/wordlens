# Third-party code

The local document reader bundles the unmodified legacy minified build of **Mozilla PDF.js 6.4.299** (`pdfjs-dist`), CMaps and standard font data. Source: https://github.com/mozilla/pdf.js / https://www.npmjs.com/package/pdfjs-dist . PDF.js is licensed under Apache-2.0; the complete license is in `vendor/pdfjs/LICENSE`. CMap and font licenses are retained in their respective directories.

The text-layer positioning rules in `reader.css` are adapted from PDF.js viewer CSS under the same Apache-2.0 license. WordLens-specific page rendering and text normalization are separate from the unmodified bundled library.

The library, worker, character maps and fonts run locally. The JavaScript decoding fallbacks for JPEG 2000, JBIG2 and CCITT are shipped unmodified from the same pdfjs-dist version, with the OpenJPEG and JBIG2 notices in `vendor/pdfjs/wasm/`. No remote scripts, CDN, PDF uploads, PDF JavaScript execution or cloud OCR service are used. The optional Windows component calls the local Windows OCR engine for an explicitly requested page. Only selected text may be sent to the existing optional MyMemory translation service.

Development-only test dependencies (`@xmldom/xmldom`, `@napi-rs/canvas`) are not shipped in the extension. See the repository lockfile for exact dependency versions.

Dictionary licensing remains in `ECDICT-LICENSE.txt`.
