# Decision log

This log records technical decisions of FreeMoCap Core with their reasons. When a decision changes, add an entry that supersedes
the old one. SkellyTracker has its own [log](https://github.com/freemocap/skellytracker/tree/development/decisions).

| # | Decision | Status |
|---|----------|--------|
| [7Q4M](entries/7Q4M-skellytracker-tells-core-what-it-offers.md) | SkellyTracker tells FreeMoCap which pipelines, models and execution providers there are; no built-in lists; the pipeline editor saves for the user | accepted |
| [2FQR](entries/2FQR-skellytracker-pipelines-beside-the-legacy-tracker.md) | The SkellyTracker pipelines run beside the legacy tracker: two engines with the same output, provider choice, exit notice, metrics window, one Python pin | accepted; item 2 superseded by 7Q4M |
