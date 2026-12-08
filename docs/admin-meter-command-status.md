# Admin meter detail: status of enable/disable commands

`GET /api/v2/admin/device/detail?imei=<imei>` (header `Authorization: Bearer <admin token>`)

For a prepaid meter (`device_type` 1) the device in `data` now has a `command_status` field
showing what happened to the ON/OFF commands sent to it by enable/disable. Other device types
don't have this field.

```json
{
  "success": true,
  "message": "successfull",
  "data": {
    "imei": "202011000690",
    "device_type": 1,
    "data": { "output": 1, "disabled": 1, "...": "..." },
    "command_status": {
      "latest": {
        "id": 12,
        "command": "relay",
        "action": "OFF",
        "status": "sent",
        "status_text": "sent, waiting for the meter to reply",
        "done": false,
        "in_progress": true,
        "attempts": 2,
        "source": "disable",
        "error": null,
        "created_at": "2026-12-04T19:00:00.000Z",
        "last_sent_at": "2026-12-04T19:00:05.000Z",
        "acked_at": null,
        "expires_at": "2026-12-05T19:00:00.000Z"
      },
      "recent": [ "... the last 5 commands, newest first, same shape as latest ..." ]
    }
  }
}
```

## Today's consumption

Every device in the detail (all types) also has `consToday`: the energy it has used **today in kWh**,
counted from midnight Lagos time, e.g. `"consToday": 12.345`. It is `0` when nothing has been
recorded yet today, and `null` if it could not be read (the rest of the detail is still returned).

## Last online

`data.last_online` is when the meter itself last sent anything to the server (a reading,
its login, a reply to an on/off command, or any other frame), in ISO 8601 UTC, e.g.
`"last_online": "2026-12-08T14:19:00.400Z"`. Changes made through the API never update it,
so it tells you whether the meter is really talking to the server. Meters that haven't
reported since this was added don't have the field yet.

Example: show "Offline" when `Date.now() - Date.parse(data.last_online) > 5 * 60 * 1000`.

## Block power mix

`blockPowerMix` shows where the power in the device's block comes from right now, in percent:

```json
"blockPowerMix": { "grid": 40, "solar": 55, "generator": 0, "battery": 5, "monitored": true }
```

The percentages come from the block's energy-source monitor (obidder). A block without one has
`monitored: false` and is shown as `grid: 100`, which is also how its meters' consumption is counted.

## Fields

| Field | Meaning |
|---|---|
| `action` | `ON` (enable / turn on) or `OFF` (disable / turn off) |
| `status` | Where the command is, see below |
| `status_text` | `status` in plain words, ready to show |
| `done` | `true` once the meter confirmed the change |
| `in_progress` | `true` while it is waiting to be sent or waiting for the meter's reply |
| `attempts` | How many times it has been sent to the meter (it gives up after 5) |
| `source` | What queued it: `enable`, `disable`, `admin_on` / `admin_off` (admin turn on/off), `frontend` (on/off from the socket app), `legacy` |
| `error` | Why it failed, when it did |
| `created_at` / `last_sent_at` / `acked_at` / `expires_at` | When it was queued, last sent, confirmed, and when it stops being tried (24 h) |

`latest` is `null` and `recent` is empty if no command was ever sent to this meter.
`command_status` is `null` if the command history could not be read; the rest of the detail is still returned.

## Status values

| `status` | Meaning | What to show |
|---|---|---|
| `pending` | Queued; the meter is offline or another command is in flight | "Waiting for meter" |
| `sent` | Sent; waiting for the meter to reply (resent every 15 s) | "Sending…" |
| `acked` | The meter confirmed the change | "Done" |
| `superseded` | A newer ON/OFF replaced it before it was sent | hide, or "Replaced" |
| `expired` | Not delivered within 24 hours | "Not delivered" |
| `failed` | No reply after 5 tries, or an ON for a disabled meter | "Failed" + `error` |

## Front end

After calling enable or disable, fetch the detail every few seconds until
`command_status.latest.in_progress` is `false`, then show `status_text`:

```js
async function waitForMeter(imei, token, { everyMs = 3000, maxTries = 20 } = {}) {
  for (let i = 0; i < maxTries; i++) {
    const res = await fetch(`${API}/device/detail?imei=${encodeURIComponent(imei)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = await res.json();
    const latest = body.data && body.data.command_status && body.data.command_status.latest;
    if (latest && !latest.in_progress) return latest;   // acked, failed, expired ...
    await new Promise((r) => setTimeout(r, everyMs));
  }
  return null; // still waiting (e.g. the meter is offline); show "Waiting for meter"
}
```

A meter that is offline keeps the command `pending` until it reconnects, so stop polling after a
while and let the user refresh later instead of polling forever.
