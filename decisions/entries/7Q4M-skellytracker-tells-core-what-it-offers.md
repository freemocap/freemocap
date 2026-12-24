# 7Q4M — SkellyTracker tells FreeMoCap what it offers

**Status:** accepted, 2026-12-24 (user). Supersedes item 2 of [2FQR](2FQR-skellytracker-pipelines-beside-the-legacy-tracker.md),
and its item 1 where it names the default pipeline.

## Decision

1. **No built-in lists.** For its SkellyTracker pipelines, FreeMoCap has no list of pipelines, models or execution providers, and
   no text about one of them. It asks SkellyTracker and shows the answer: names, descriptions, order, default, and why something
   cannot run. The legacy tracker and DLC stay as they are.
2. **The choice is a key.** A setting holds the key of a pipeline (`<pipeline_id>@<source>`), or null for the default of
   SkellyTracker. A name from before this decision, for example `standard`, returns to null.
3. **What a pipeline gives, and what a feature needs.** SkellyTracker says which points a pipeline gives. FreeMoCap compares that
   with the need of its own feature: a recording needs a body. A person box, hands and a face are optional.
4. **A choice never changes silently.** A chosen pipeline that is gone or broken stays selected with the reason, and the start
   is refused.
5. **The record.** A recording keeps the key, the version and the full contents of its pipeline. A recording with an old short
   name still opens.
6. **The pipeline editor saves.** "Save" writes to the folder of the user through SkellyTracker, which checks again and never
   changes a built-in pipeline. "Export…" writes any file, also one that is not finished. The editor blocks what it can, and the
   server gives the list of the other problems.
7. **A running pipeline keeps its contents.** A save of the pipeline that runs applies at the next start.

## Reason

- Items 1 to 3: a user can make a pipeline, so a list in FreeMoCap is always incomplete. SkellyTracker stays usable without
  FreeMoCap, so it does not say what is good for a FreeMoCap recording.
- Item 4: another pipeline gives other results.
- Item 5: the user can change or delete the file later.

## Consequences

- The editor has no graph checks of its own. Without a server, it opens and exports a file, and shows no problems.
- The names in item 2 were never in a release, so there is no conversion of them.

## Alternatives rejected

- A table from old names to keys: it is another built-in list.
- Extra fields in the pipeline file for FreeMoCap: the format belongs to skellyspecs, and the present format is sufficient.
