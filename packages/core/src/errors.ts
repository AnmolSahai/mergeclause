export type MergeclauseErrorCode = "conflict" | "policy" | "invalid" | "usage";

export class MergeclauseError extends Error {
  readonly exitCode: number;
  readonly code: MergeclauseErrorCode;

  constructor(message: string, exitCode: number, code: MergeclauseErrorCode) {
    super(message);
    this.name = "MergeclauseError";
    this.exitCode = exitCode;
    this.code = code;
  }
}
