# Markdown

## Don't hard-wrap lines

Write each paragraph, list item and table row on one line. The editor soft-wraps it.

That's because each edit to a hard-wrapped paragraph reflows the lines after it, hiding the real change in the diff.

## Start every list item on its own line

A line opening with a marker, such as `-`, a number, ❌ or ✅, is a list item. Start it on a new line, even where the renderer would join it to the line above.

## Write JSON in a `json` block, whole

Mark JSON as `json`, not `jsonc`, and write a whole value, with no comments and no trailing commas. Say in the prose what a comment would. Mark a template that isn't JSON until something fills it in as `text`. The formatter indents the rest.

That's because a reader can copy the block and send it. The formatter adds trailing commas to a `jsonc` block, and leaves a block that it can't parse as it was.

- ❌ `"drafts": { "days": 7 },`, a member with no object around it
- ✅ `{ "drafts": { "days": 7 } }`
