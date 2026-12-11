# Interview progress date filters

From and To are optional local calendar dates. They use the same browser time
zone as the timestamps in Past attempts. From includes its day's start; To
includes its entire day and ends just before the next local day's start.
Calendar-day arithmetic, rather than a fixed 24-hour duration, handles DST.
Device history and account history use the existing normalized attempt time;
filtering does not rewrite stored timestamps or report payloads.

The native pickers restrict From with To as its maximum and To with From as
its minimum; the same date is allowed. Bounds follow complete date input and
are removed when the corresponding endpoint is cleared. Native constraints
assist date selection but do not replace validation of manually entered ranges.
When an edited From exceeds To, its error is associated with From; editing To
before From associates the error with To. Neither field is silently corrected.

Date filters combine with the existing problem, difficulty, language, duration
and workspace filters. Past attempts, phase charts, topic counts, weakness
summaries and batch downloads all use the same matching attempts. Problem-card
attempt counts and the recent practice snapshot retain their existing scope.

A committed, valid date change resets pagination to its first page. Clearing
both dates removes only the date restriction. An incomplete, invalid or reversed
range keeps the last valid date bounds, shows a text error associated with the
invalid field, and does not reset pagination. Other filters remain usable.
An empty result from a valid range is not an input error. History refreshes
retain the current date bounds, as they retain other applicable filters.

Each endpoint is cleared through its native date control. Clearing a complete
date removes that endpoint's bound without changing other filters; leaving a
partially entered date instead retains the last valid range and shows an error.
Leaving a date control also validates its current state: clearing the last native
segment may not emit input or change when the string value was already empty.

The controls use native date inputs and keyboard interaction. Narrow screens
retain the lobby's 44 CSS pixel minimum input height. No custom calendar,
storage key, server filter or change to report compatibility is introduced.
