The SPEC §7 tigermilk.yaml example is not valid YAML; ai_flags and default are list items in the importance list.

SPEC §7 writes `ai_flags: true` at the same indent right after the `importance:` list. YAML parsers reject that (a unit test in test/unit/config.test.ts proves it). TigerMilk reads `- default: boring` and `- ai_flags: true` as items of the list (the prototype's form), and also accepts a mapping `{ rules, default, ai_flags }`. The SPEC example should be updated.
