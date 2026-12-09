declare module "diff-match-patch" {
  export class diff_match_patch {
    diff_main(text1: string, text2: string, checklines?: boolean): Array<[number, string]>;
    diff_cleanupSemantic(diffs: Array<[number, string]>): void;
  }
  export const DIFF_DELETE: -1;
  export const DIFF_INSERT: 1;
  export const DIFF_EQUAL: 0;
}
