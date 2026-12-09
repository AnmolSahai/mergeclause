/**
 * workerd's node:module createRequire() returns a function with no resolve().
 * pdf-parser.ts calls require.resolve at import time, which aborts the isolate
 * before any request, including docx-only requests. This shim answers the two
 * specifiers that file resolves. It does not implement general require().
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
