# Help calibrate

How much an app can hold has been measured on one watch, a Suunto Vertical with software 2.50.28. You can help by
reporting how your own app behaved on a watch, or by measuring a watch with the `heap-hold` probe. Report either in
a [calibration issue](https://github.com/raipe/suuntoplus-sandbox/issues/new?template=calibration.md).

## Report your own app

Any watch helps, the Vertical included. So does an app that ran well, especially a large one. The signs of an app
that did not fit are:

- it could be selected in the start menu but was not there in the exercise
- it showed a black screen in the exercise
- the watch's system event log has lines like `ERR DUKTAPE : JSalloc:1036`

Include the sandbox's report for the same package, with the ID of the display it was built for:

```
npx suuntoplus-sandbox app.fea --display q --json report.json
```

The report is enough if you do not want to share the app.

## Get the system event log

Connect the watch to the SuuntoPlus Editor and choose **View system events** under the watch. Get the log soon after
the exercise.

Issues are public, and the log covers everything the watch did, not only the app. Share only the lines from around
the time the app ran, and check them for device names and serial numbers.

## Measure a watch

`heap-hold` holds a fixed amount of memory until it is unloaded. Running it with different amounts shows how much an
app can hold on that watch.

**These probes can freeze the watch, so that it must be restarted.** Do not run them during an exercise you want to
keep. `heap-hold` has frozen a Vertical with small blocks, and with 66560 bytes in 4096-byte blocks allocated as the
app was selected. The settings below avoid both, but a freeze is still possible.

You need a clone of this repository, Node 22.18 or later, and the SuuntoPlus Editor.

1. Set `HOLD_BYTES` in `heap-hold/main.js`, starting from 40960. Leave `HOLD_AT` at `'menu'`, `BLOCK_BYTES` at 4096
   and `BLOCK_KIND` at `'bytes'`.
2. Build `heap-hold` in the SuuntoPlus Editor for your watch and deploy it. Keep the built `.fea`.
3. Select the app and stay in the start menu for at least a minute: the probe allocates its memory there after about
   30 seconds. Then start an exercise, let it run for at least 5 minutes, and end it.
4. Get the system event log and find the probe's lines, which contain `JS p `:
   - `hold 40960 in 4096 bytes ok`, then `alive` every minute until `end`: the watch held the amount
   - `hold ... failed`, or `alive` lines that stop before `end`: it did not
   - no `hold` line: the app was unloaded or the watch froze before the probe allocated, or the exercise was too short
5. Run the same `.fea` in the sandbox, from the root of the repository, and keep the output:

   ```
   npm install
   node calibration/heap-hold/match.ts heap-hold.fea
   ```

6. Repeat with 5120 bytes more, until an amount is not held or the watch freezes. Stop there.

Even one run is useful. Report every amount you tried, held or not, and any freeze.

## Check the engine

The other probes check how the watch's JavaScript engine behaves. They have run on a Vertical only, and are worth
running on another watch model or a newer software version.

| Probe | Checks |
|---|---|
| `block-limit` | the largest single allocation, and where arrays, strings, objects and functions reach it |
| `engine-probe` | which language features exist, and whether scripts are strict code |
| `scope-probe` | how deep calls can go, what template scripts see of each other's variables, and switching views |
| `stack-probe` | how far the value stack grows, regular expressions, and `this` in view scripts |

Build and deploy a probe as it is, select it, and start an exercise. Let `scope-probe` run for at least 40 seconds, as
it switches views during the exercise; the others are done within a few seconds. Then share the lines that contain
`JS ` from the system event log in a calibration issue. The comments at the top of each probe's `main.js`
and `t.html` explain them.
