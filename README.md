# FormHarvest · Word forms to Excel

**Did the last form add a field? Does the recipient need the filenames?** FormHarvest turns each Word table form into one Excel row. Review new labels, trace duplicate answers back to their source cells and export just the columns you need.

[**Try four sample forms**](https://wjdjwh.github.io/formharvest/) · [Offline file](index.html) · [简体中文](README.zh-CN.md) · [MIT](LICENSE) · 0.2.1

![Four Word forms mapped into rows. Two possible projects are shown with their source coordinates.](docs/demo.png)

## Try it without your files

Open the demo or visit [index.html](index.html) on GitHub and click **Download raw file**. Double-click the saved file to use it offline with a recent desktop browser. Click **English** to load four fictional craft-fair forms. No Office installation or sign-in required.

1. The second form moves ID to row two. Its full `9007199254740993` still appears in the ID column.
2. The third form lists two projects. Pick **Paper lanterns** or **Shadow theatre** after checking **View table**. If you leave it undecided, the exported cell stays blank and the notes record both locations.
3. Click **Review labels →**. The fourth form calls its team “Group name”. Check its source, select **Team** and click **Confirm alias**. Team coverage moves from 3/4 to 4/4.
4. Open **Review labels →** again. This form also has a **Booth**. Click **＋ Add field** to give it a column. Only the last form has a booth number, so you should see `B-07` and three missing labels.
5. Click **Full Excel report** for an internal review copy. Every input gets a row, including failed reads in a mixed batch. **Sample files** produces a ZIP of DOCX test files for an end-to-end trial.

## Export only what someone needs

Suppose the check-in desk only needs IDs. Click **Choose columns**, tick **ID** and inspect the four rows. Click **Save selected columns**. Open the workbook to check the leading zeroes in `0007` and the final digit in `9007199254740993`.

| Export | Contents | What happens to incomplete answers |
| --- | --- | --- |
| Full Excel report | Filenames, fields, review status, notes and coordinates | Unresolved answers are blank with a reason |
| Choose columns | Just the selected headings and values | Resolve unreadable files and multiple matches in selected fields first. Explicitly confirm missing or blank answers. |

Both exports include all input rows in order, regardless of preview filters. Column selections start empty each time. The selected text can still contain identifying details. Check headings and values before sharing.

## What the label review tells you

| What you see | What to check |
| --- | --- |
| In 3 / 4 files | Three readable documents contain the label or an alias. Blank answers count as present. Unreadable files stay in the results and are excluded from this denominator. |
| Multiple | More than one candidate in the same document, even if the texts agree. Pick a value or leave the cell blank. The coverage count still reflects the original duplicates after you pick. |
| Unmapped | A label outside your rules, including extra fields past the 40-field limit. Search by label, page through occurrences and click a filename and location to inspect the source. |

Choosing an alias target previews coverage gains, conflicts in affected files and manual picks that would reset. Aliases apply to the whole batch. Editing a field resets its picks. When a file has both spellings, the result stays blank until you choose a match. Adding a new column also checks earlier files for missing labels.

You can leave an unrelated label unmapped. Each affected row stays marked for review. Its notes give a count and up to six value locations, with the remaining count shown. Unmapped labels and answers are excluded from the export. A value next to an empty label, or a label too long to use as a rule, also appears for source review. Correct those in the original document.

## Will it read my forms?

Use ordinary Word body tables with adjacent label and value cells. Each row can contain several pairs.

| ID | 0007 | Project | Sun prints |
| --- | --- | --- | --- |
| Team | Tidal Press | Notes | Morning session |

The first readable form with usable labels suggests up to 40 fields. Review the selection, remove headings mistaken for fields or add another label from a source table. Labels use NFKC normalization, lowercase, trimmed and collapsed whitespace and ignore a trailing colon. Values retain their text. Matching scans all supported body tables in a file. There is no fuzzy matching.

- A missing label, an empty value and multiple candidates have separate states. In the full report, `T1 · R4 · C2` means table 1, row 4, value cell 2. A check mark records a manual pick.
- A horizontally spanned cell counts as one physical cell. Single-cell headings are skipped with a note. Rows with three or more odd-numbered cells, vertical merges, nested tables and certain complex elements are rejected to avoid ambiguous mapping.
- Body paragraphs, headers, scanned pages, protected or encrypted documents and old `.doc` files are outside the supported layout. Some unsupported structures produce a warning or a Chinese parser message. Formatting inherited from document styles is not fully resolved. Check important outputs against the originals.
- The browser requires support for `DecompressionStream('deflate-raw')` for compressed DOCX files. Up to 100 files or 128 MiB per batch, 24 MiB per document and 4 MiB for each main XML part. Further caps apply to tables, text and XLSX cells. Split large batches if needed.

## Use the same rules next week

**Save rules** exports a JSON template with the field labels and aliases, excluding values and individual choices. Load it in the browser before choosing the next batch, or pass it to the CLI. One field can have up to 24 aliases. Each label or alias can belong to only one field.

```json
{
  "format": "formharvest-1",
  "fields": [
    {"label": "ID", "aliases": ["Entry number"]},
    {"label": "Team", "aliases": ["Group name"]}
  ]
}
```

### Command line

Use the project source with Node.js 22.15+ and a fresh output filename. Replace the example paths with your own. A folder is scanned at one level in filename order. The CLI rejects symlinks and refuses to overwrite existing output.

```sh
node cli.cjs --help
node cli.cjs -o summary.xlsx "forms folder"
node cli.cjs --rules FormHarvest.rules.json -o review.xlsx "form 1.docx" "form 2.docx"
node cli.cjs --rules check-in.json --fields-only -o check-in.xlsx "forms folder"
```

Exit code **0** means written without flags, **1** means written with rows to review, and **2** indicates an error. Without rules the first usable form determines fields. The CLI keeps ambiguous values blank and uses Chinese review columns. It prints counts without form contents.

For `--fields-only`, supply a template containing exactly the fields to export. Unreadable files, multiple matches, missing labels or blank values in selected fields stop the command with exit code **2** before writing. Use the full report to find the problem. The browser can resolve multiple matches and confirm blanks manually.

An unmapped pair also triggers exit code **1** on a successful write, even for an intentionally partial template. For example, `files=2 fields=4 review=1 unreadable=0 unmapped=2` means the workbook was written, one file needs attention, and two label/value pairs had no matching rule. The `unmapped` counter appears only when nonzero. Existing `formharvest-1` templates still load.

## Privacy and development

GitHub Pages serves the demo. The app processes all documents in your browser, with no upload, analytics or persistent storage. For sensitive batches, download the single HTML file and open it offline. Matching includes unrelated tables if their labels match. Cells are written as literal text, including strings starting with `=`. Reloading discards the batch. Examples and screenshots use fictional data.

```sh
node build.cjs
node build.cjs --check
node --test
```

The standalone file embeds its scripts, styles and license. The ZIP reader and text-only workbook writer reuse MIT-licensed code from DraftSift, PackRoll and ColumnLoom. See [LICENSE](LICENSE). For a reproducible bug report, make a tiny fictional table and describe its cell order. Please keep private forms private.
