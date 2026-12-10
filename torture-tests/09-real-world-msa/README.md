# Real-world Word fixture

This folder is the repository's real-world fixture kit. `base.docx` is a public MSA. `left.docx` and `right.docx` are programmatic edits used by the tests. They are not Microsoft Word saves. The script below is how two people produce a Word-saved pair from the same base. It does not replace `left.docx` or `right.docx`.

## Source and license

`base.docx` is the Common Paper Cloud Service Agreement, cover page and standard terms, version 3.0, unmodified.

- Copyright Common Paper.
- License: Creative Commons Attribution 4.0 International (CC BY 4.0). https://creativecommons.org/licenses/by/4.0/
- Standard page: https://commonpaper.com/standards/cloud-service-agreement/
- That page, fetched on 2026-12-10, says: "Common Paper agreements are free to use and modify under CC BY 4.0." The same page says the license information and the link to the Standard Terms have to stay in the agreement.
- Download URL: https://commonpaper.com/standards/cloud-service-agreement/3.0/cover-page-and-standard-terms-docx/
- On 2026-12-10 that URL responded `301` to https://commonpaper.com/wp-content/uploads/2026/10/Common-Paper-Cloud-Service-Agreement-v3.0-cover-page-and-standard-terms.docx
- SHA-256 of `base.docx`, and of that download on 2026-12-10: `9e7f74142913dec48f750de2b19e94da72e67593d0a389c494b22a1bae1e2430` (126,859 bytes). The committed file and the public file were identical.
- `docProps/core.xml` records the creator as Tiffany Bui LeTourneau. `docProps/app.xml` records Application as Microsoft Office Word.

`LICENSE.md` in this folder is the same attribution. If the public file's hash changes, do not overwrite `base.docx` until the tests are updated. Re-check the CC BY 4.0 line on the standard page before using a newer download.

### Fetch it again

1. Open https://commonpaper.com/standards/cloud-service-agreement/ and confirm the page still says the agreement is CC BY 4.0.
2. Download https://commonpaper.com/standards/cloud-service-agreement/3.0/cover-page-and-standard-terms-docx/ and follow the redirect.
3. Compare the SHA-256 to the hash above before replacing `base.docx`.
4. Keep this attribution with the file. Keep the license notice and the Standard Terms link inside the document.

## Two-person edit script

Both people start from an unmodified copy of `base.docx`. Do not start from `left.docx` or `right.docx`. In Microsoft Word, turn Track Changes on before the first edit, and set the user name as specified. Save each person's file from Word. Each person makes the six edits below and no others. The overlapping edit is the Pilot length. One person also edits a table cell, inserts a comment, and applies a formatting change. The other person does the same kinds of edits in different places.

### Reviewer A

Word user name: `Tax Counsel`. Track Changes: on.

1. Overlapping clause. In the Order Form table, row `Pilot`, right-hand cell, find `limited [fill in length of pilot/trial, e.g. 3 months] trial`. Replace `3 months` with `30 days`. Leave the rest of that cell as it is.
2. Taxes paragraph. In Standard Terms, Payment & Taxes, the paragraph that begins `Taxes.` Replace `duties, taxes, and levies` with `duties, taxes, levies, and similar charges`.
3. Table cell. In the Order Form table, row `Cloud Service Fees`, right-hand cell, replace the first `[fill in $ amount]` with `$48,000`.
4. Payment dispute. In the paragraph that begins `Payment Dispute.` replace `within 30 days of an automatic payment` with `within 15 days of an automatic payment`.
5. Comment. Select `However, Customer is not responsible for Provider’s income taxes.` in the Taxes paragraph. Insert a comment by Tax Counsel: `Confirm this still excludes gross-receipts taxes.`
6. Formatting. In the paragraph that begins `Fees.` select `U.S. Dollars` and apply bold. Do not change the characters.

Save as `reviewer-a.docx` from Word.

### Reviewer B

Word user name: `Privacy Counsel`. Track Changes: on. Start again from the unmodified `base.docx`, not from Reviewer A's file.

1. Overlapping clause. Same Pilot cell, same phrase `limited [fill in length of pilot/trial, e.g. 3 months] trial`. Replace `3 months` with `90 days`. Leave the rest of that cell as it is.
2. Personal data. In Privacy & Security, the paragraph that begins `Personal Data.` Replace `must enter into a data processing agreement` with `must enter into a data processing agreement and a privacy addendum`.
3. Table cell. In the Key Terms table, row `DPA`, right-hand cell, replace `[Attach or describe where to find.]` with `See the Privacy Addendum attached as Exhibit A.`
4. Prohibited data. In the paragraph that begins `Prohibited Data.` replace `unless authorized by the Order Form or Key Terms` with `unless the Order Form or Key Terms authorize that submission in writing`.
5. Comment. Select `Before submitting Personal Data governed by GDPR`. Insert a comment by Privacy Counsel: `Ask whether UK GDPR should be named here.`
6. Formatting. In the paragraph that begins `Logo Rights.` select `Customer's name and logo` and apply italic. Do not change the characters.

Save as `reviewer-b.docx` from Word.

The Pilot length is the overlap: `30 days` against `90 days`, both replacing `3 months` in the same cell. A three-way merge of the committed `base.docx`, `left.docx`, and `right.docx` keeps that pilot sentence as the base text. The conflict label is a short quote of the base text, not the internal path `p19`. The comment starts:

```text
Conflict 1: both sides edited "Customer may access the Cloud Service for a limited [fill in…".
```

The CLI prints:

```text
Conflict 1: "Customer may access the Cloud Service for a limited [fill in…" (path p19)
```

Non-overlapping edits land as tracked changes. `left.docx` and `right.docx` are the files the tests read. They are described in `LICENSE.md`. A Word-saved pair from the script above is not committed.
