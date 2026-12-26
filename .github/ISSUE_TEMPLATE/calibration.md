---
name: Calibration
about: How an app or the heap-hold probe behaved on a watch
title: 'Calibration: <watch model>'
---

<!-- Issues are public: check logs for device names and serial numbers. -->

- Watch model:
- Watch software version:
- Display ID the app was built for:
- suuntoplus-sandbox version or commit:

**What ran**: your own app, or `heap-hold` with which `HOLD_BYTES`

**What happened on the watch**: ran through the exercise (how long), missing from the exercise, black screen, froze...

**System event log lines** (`JSalloc`, `JS p`, `ReleaseMem`):

```
```

**Sandbox result**: the report (`--json`) for your own app, or the output of `match.ts` for `heap-hold`
