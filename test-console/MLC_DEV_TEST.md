# MOS DEV MLC Works

Open **MLC Works** in the console. The same view is available at the console URL
with `?workflow=mlc`. Use **Prepare new registrations** for workbook preparation
and **Review existing works** for checking Song Codes and possible claims.
The test never signs in to the MLC Member Hub or submits a work.

A work may be exported without recording details. If a primary recording is
supplied, enter its title and artist together. An ISRC is optional and is
validated when supplied.

Search manually in The MLC by work title or writer name. Compare the writer
credits before recording a lookup decision in the Sheet. In BMI Songview,
**Coming For My Job AI** is Brad's example for checking the writer IPI. Its
Songview result lists a writer and leaves Publishers empty. Use BMI to check
writer and publisher IPIs against the named parties on each work. Record the
approved values in the Sheet.

Brad's preferred publisher for new drafts is **Rye 51 Music, LLC**. Start with
**100% collection share** as an editable suggestion and verify the actual share
for each work. The reply appears to give 100% for **Coming For My Job AI**, but
does not explicitly identify that work's publisher. Confirm the credited
publisher and its publisher IPI before preparing a real registration. Keep the
known 15% share on **MONSTER**. These sponsor defaults are guidance for real
drafts. Fictional test data and export validation are separate.

1. Choose **Create example Sheet** on the first visit. MOS creates one private
   fictional workbook under the DEV deployment account and remembers its ID.
   Repeated visits read the same workbook. Its Drive permissions control who can
   open or edit the Sheet. The console displays its fictional test rows.
2. Verify that **Fictional Night Signal** is ready. The existing work stays in
   claim review, the ambiguous match stays on hold, and the missing-share work
   stays out of export.
3. Choose **Download test workbook**. In the downloaded XLSX, only Fictional
   Night Signal is present, on two writer rows. The first row carries the
   primary recording and the 25% fictional collection share. The second writer
   is a continuation row. The extended mix remains linked in the Sheet.
4. If you have edit access, change the first work's Lookup decision in the Sheet
   from `NEW_CONFIRMED` to `AMBIGUOUS`. Click **Refresh from Sheet** and verify
   that the work is held and the download is disabled. Restore the original
   value when finished.

The workbook is a DEV example, marked **DO NOT UPLOAD**. The exporter matches
the 21 headers in Member Hub template v1.2, preserves identifiers as text, and
blocks a batch over 300 data rows. To test against the original workbook, select
the unedited `MLCBulkWork_V1.2.xlsx` in **Official MLC template** before download.
MOS preserves the template's four worksheets and replaces the example rows on
the **Format** tab. The picker accepts the exact copy verified for this release.
Portal upload acceptance still needs an authorized real work test. The lookup
decisions in this test are fixtures or manual Sheet entries. The **Public MLC
Work Search** link allows a separate read-only lookup.
