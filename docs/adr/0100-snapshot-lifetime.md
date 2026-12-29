# ADR 0100 — Retire the isolated snapshot with its session

Keep ADR 0099's bounded, local, latest-only projection. Distinguish the
end of a worker's permission to publish from disabling the feature. A
spent writer cannot publish more; the saved text can still be read.
Disabling the feature or permanently removing the selected session revokes
both immediately, then unlinks the snapshot and any pending replacement.
The test operator owns a unique private directory. No browser path,
delete method or execution grant. A removal of another session is inert.
Use stock `SessionRemoved` so a cleanup failure is visible to the host;
repeat cleanup safely. Revoke before file I/O and check the same pin after
asynchronous operations. Already delivered text cannot be recalled.
Archive is not deletion. No production data migration or retention change.
