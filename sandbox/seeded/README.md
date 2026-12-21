# Seeded faults

Deliberate faults planted in the sandbox app so that the agency's detectors can be tested
against known answers. `catalogue.json` lists them; `catalogue.schema.md` defines the format.

The catalogue is empty in phase 1: only the format and its validator exist. Phases 4 to 8
add faults for their categories, each with the detectors expected to find it.

Never put real secrets or real data here or in the seeded code. This repository is public.
