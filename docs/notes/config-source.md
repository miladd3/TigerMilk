tigermilk.yaml is read from the repo's working tree, then HEAD, then defaults; the editor writes the file and commits only on "Save and commit".

Reason: the file is "reviewed like code" (SPEC §7), so TigerMilk never commits it silently. Reading the working tree means an edit takes effect for new tasks immediately, even before it is committed. An open review re-reads the config on every load, so a rules change reclassifies it right away (the AI overview is not re-run).
