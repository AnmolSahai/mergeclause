/**
 * workerd's createRequire() has no `.resolve`. pdf-parser.ts calls it at import,
 * which aborts the isolate before a request. This alias only answers the two ids
 * pdf.js asks for. The real worker module is assigned to globalThis.pdfjsWorker.
 */
const RESOLVED: Record<string, string> = {
  "pdfjs-dist/legacy/build/pdf.worker.mjs": "/tmp/pdfjs-dist/legacy/build/pdf.worker.mjs",
  "pdfjs-dist/package.json": "/tmp/pdfjs-dist/package.json",
};

interface RequireResolve {
  (id: string): string;
}

interface RequireFunction {
  (id: string): never;
  resolve: RequireResolve;
}

export function createRequire(_filename: string): RequireFunction {
  const requireShim = ((id: string): never => {
    throw new Error(`workers shim: require(${JSON.stringify(id)}) is not implemented`);
  }) as RequireFunction;
  requireShim.resolve = (id: string): string => {
    const hit = RESOLVED[id];
    if (hit) return hit;
    throw new Error(`workers shim: createRequire().resolve is not implemented for ${id}`);
  };
  return requireShim;
}
