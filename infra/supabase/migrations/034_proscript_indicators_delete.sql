-- Let an author take their own published study back out of the library.
--
-- 033 deliberately granted UPDATE and not DELETE, on the grounds that nothing in the product
-- removed a published indicator and a grant nothing uses can only be misused. That is no
-- longer true: the author-facing surface now has a delete, so the grant follows the feature
-- rather than preceding it.
--
-- The row is deleted outright rather than soft-deleted. A soft delete would have to be
-- filtered out of every read, and the one thing it buys -- undo -- is not offered here;
-- pretending otherwise would leave a hidden row that still holds the source hash and so
-- still blocks anyone from publishing that study again.
--
-- What deletion does NOT reach: a chart that already added the study carries its own copy of
-- the source (see ARCHITECTURE.md, "Custom ProScript Indicators"), so other people's charts
-- keep drawing it. That is the same snapshot behaviour that makes the library survivable when
-- the catalog is down, and it is stated in the confirm dialog rather than worked around.

begin;

grant delete on public.proscript_indicators to service_role;

commit;
