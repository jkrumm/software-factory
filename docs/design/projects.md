# Projects

The operator opens Projects to compare the estate, then opens one project to investigate.
The index answers which project needs attention; the project overview answers what to inspect next.
Production and hygiene show exceptions; open and shipped Issues show movement. Plan progress is not on the index: the
Pulse's board says where each product stands, and a project's Plan tab has its rows.

Keep the grouped comparison table and the phone cards on the same project rows. The record keeps its existing tabs; each tab makes one kind of evidence easier to read.

- Row: a project on the index; an Issue, plan row, probe or configuration key in a detail tab.
- Measures: open and shipped counts add; medians, ratios and status do not.
- Dimensions: project, Herdr group and Issue state.
- Time: hourly ships over seven days; current work and health are snapshots.
- Reference: the prior seven days for medians; the recorded total for progress.
- Relationship: each index row opens the same project's health, work, plan, shipments, hygiene and setup.

## Remaining lint findings

- **Project comparison (`table.tsx`):** The search input feeds the same local row model as sorting and quick filters. Keep the native table, column widths and whole-row activation together: the compact desktop design must fit 32 projects in six groups, keep the project and header pinned while scrolling, and let the row itself take focus and preview its digest. The two minimum/maximum bounds and inline column widths preserve readable cells and the internal scrollport. The table, header, group and first-column surfaces remain opaque so scrolled cells do not show through them. A `DataTable` migration must prove those behaviors together rather than exchange them for a cleaner count.
- **Overview (`overview.tsx`):** The fixed tracks in the open-Issue row keep the kind icon and Issue number aligned across rows; the reason shares the title's starting edge. Keep that alignment until the open-Issue preview has a shipped row that reserves those tracks.
- **Setup (`setup.tsx`):** The configuration table displays a static read-only schema in file order. It needs native row headers but not sorting, selection or a column menu, so it uses the static table even though the server provides the rows.
- Formatting, query preloading and route-search findings are reserved for `console-baseline-data`.
