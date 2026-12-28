# Title of the artifact

> **TLDR.** What is proposed, why, and what you are asked to decide, in three sentences at most.

## Decision

The one thing that needs a yes, a no or a change. Say what happens without an answer.

## Options

|Option|Cost|Reversible|
|-|-|-|
|Recommended option|Time, risk, money|Yes|
|Alternative|Time, risk, money|No|

Recommendation: the option, and the one reason it wins.

## How it works

The shape of the change in a few short paragraphs or a list. Name the parts by what they do.

- First step
- Second step

```
a command or a snippet worth reading
```

## Risks

What can go wrong and how it would show. Say which risk you would not take.

## Proof

What was run and what it showed. For a Report, this is the section to read first: what changed, what was verified, what is left.

## Open questions

- What you could not settle and who can.

<!--
  The Console renders this at 18 px (the reader can make it 16 or 20), about 76 characters wide and centred in the pane.
  A Markdown page has no figure: a diagram (never ASCII art in a fence) makes it an HTML artifact, started from artifact.html.
  A table takes that width and scrolls sideways inside itself when it is wider: keep it to about five columns. Raw HTML is
  dropped; an https image loads from a host the owner lists (a presigned link from his bucket: `imgcli private <file> --json`) and `factory artifact submit` refuses any other image, raw.githubusercontent.com included. Submit it with:
    factory artifact submit <issue> --attempt <n> --kind report --title "..." --content @artifact.md
  A Spec (`--kind spec`) opens with Build (what will be built, at most eight lines) and Decided (each choice and why, a line each); its text outside <details> blocks, fences and images is at most 4000 characters. Put the rest in <details><summary>one line</summary> ... </details>, a screenshot or a diagram.
-->
