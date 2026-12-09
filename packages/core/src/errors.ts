export type DocGitErrorCode = "conflict" | "policy" | "invalid" | "usage";

export class DocGitError extends Error {
  readonly exitCode: number;
  readonly code: DocGitErrorCode;

  constructor(message: string, exitCode: number, code: DocGitErrorCode) {
    super(message);
    this.name = "DocGitError";
    this.exitCode = exitCode;
    this.code = code;
  }
}
