---
name: spreadsheets
description: Analyze spreadsheet attachments and prepare rectangular tables for an editable Excel workbook or CSV export.
---

Preserve units, column names and source scope. Separate observations from assumptions; distinguish missing values from zero. Check arithmetic and identify the rows or sheets supporting conclusions. Attached workbook text excludes hidden sheets and does not execute formulas or macros.

For export, return one rectangular table in a single fenced `csv` or `tsv` block, with a header row. Quote delimiters and embedded newlines using CSV rules. Do not mix narrative into the data block. Excel export creates a single sheet and preserves values as literal text: formulas, macros, charts and formatting are not executed or reproduced. Explain this if the user requires a calculation workbook. CSV export neutralizes formula-leading cells when opened in a spreadsheet app.
