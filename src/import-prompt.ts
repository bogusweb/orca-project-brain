// The prompt the panel shows for making a bundle with Claude (or any assistant that can write
// files). Kept apart so the panel, the README and the tests use the same text.

export const BUNDLE_PROMPT = `Export everything you know about this project as a Project Brain bundle for Orca.

Create a zip file named <project>-brain.zip with this layout:

- bundle.json: {"version": 1, "repository": "<owner>/<repo>", "name": "<project name>"}
  ("repository" is the GitHub repository of the code; use "path": "~/path/to/checkout" instead if there is none.)
- project.json: {"goal": "<the project's goal in one sentence, at most 280 characters>"}
- INSTRUCTIONS.md: the standing rules every agent must follow in this project, at most 16,000 characters: conventions, preferences, what is already approved, how to communicate and in which language.
- memory/<short-name>.md: one note per subject (decisions, architecture, status, open questions, people's preferences). Lowercase names with hyphens, at most 200 notes. Each note starts with:
  ---
  title: <at most 64 characters>
  description: <one sentence on when to read it, at most 150 characters>
  updated: <ISO 8601 date>
  ---
  followed by the content, at most 8 KB.
- files/: longer material worth keeping whole, as Markdown: specs, plans, issue lists, and a dated summary of the conversation history with its decisions and open items.

Include the project's memory, knowledge files and documents. Leave out secrets, tokens and passwords. Give me the zip to download.`
