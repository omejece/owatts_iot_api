# Admin meter control: turn on/off, enable/disable

There are two separate controls for a prepaid meter (`device_type` 1):

| Control | What it does | Who can use it |
|---|---|---|
| **Turn on / turn off** | Switches the meter's relay. Day-to-day power control. | Admin (this API); users through the app (socket `onn_device` / `off_device`) |
| **Enable / disable** | Disable **locks the meter off**. While disabled, nobody can turn it on or off. Enable unlocks it and turns it on. | Admin (this API) and the merchant |

So a disabled meter stays off until it is enabled. Turning it on or off is refused while it is
disabled, both here and from the user app.

All four endpoints:

- base URL `http://66.29.130.36:5016/api/v2/admin`
- header `Authorization: Bearer <token>` (from `POST /api/v2/admin/login`, valid 2 hours)
- body `{ "imei": "<meter imei>" }`, `Content-Type: application/json`

## Turn a meter off

```http
PUT /api/v2/admin/device/turn_off
Authorization: Bearer <token>
Content-Type: application/json

{ "imei": "202011000690" }
```

## Turn a meter on

```http
PUT /api/v2/admin/device/turn_on
Authorization: Bearer <token>
Content-Type: application/json

{ "imei": "202011000690" }
```

Responses for turn on / turn off:

| Status | Body | Meaning |
|---|---|---|
| 200 | `{ "success": true, "message": "Meter turn-off queued", "data": { "command": { ... } } }` | Saved and the command was queued for the meter. `data.command` is the queued command (see the command status doc). |
| 409 | `{ "success": false, "message": "Meter is disabled. Enable it before turning it on or off.", "data": { "disabled": 1 } }` | The meter is disabled. Nothing was changed. |
| 404 | `{ "success": false, "message": "Invalid imei number" }` | No device with this IMEI |
| 400 | `{ "success": false, "message": "imei is required" }` or `"Only prepaid meters can be turned on or off here"` | Bad request |
| 403 | `Forbidden` / `Invalid token` | Log in again |

## Disable a meter (lock it off)

```http
PUT /api/v2/admin/device/disable
Authorization: Bearer <token>
Content-Type: application/json

{ "imei": "202011000690" }
```

Turns the meter off and locks it. From now on, turn on / turn off is refused for this meter
(here with 409, in the user app with a `meter_disabled` event) until it is enabled.

## Enable a meter (unlock it)

```http
PUT /api/v2/admin/device/enable
Authorization: Bearer <token>
Content-Type: application/json

{ "imei": "202011000690" }
```

Unlocks the meter and turns it on. After this it can be turned on and off again.

Responses for enable / disable:

| Status | Body | Meaning |
|---|---|---|
| 200 | `{ "success": true, "message": "Successfully disabled", "data": [] }` (or `"Successfully enabled"`) | Saved and the OFF (disable) or ON (enable) command was queued |
| 401 | `{ "success": false, "message": "Not authorized" }` | No device with this IMEI |
| 403 | `Forbidden` / `Invalid token` | Log in again |

## Checking that the meter actually switched

A 200 means the command is **queued**, not that the meter has switched yet: it is sent when the
meter is online and confirmed when the meter replies. Read the result from the meter detail:

```http
GET /api/v2/admin/device/detail?imei=202011000690
Authorization: Bearer <token>
```

- `data.data.disabled`: `1` while the meter is disabled (locked)
- `data.data.control`: `1` = should be off, `0` = should be on
- `data.data.output`: what the meter last reported
- `data.command_status.latest`: the last command and whether the meter confirmed it (`status: "acked"`).
  See `docs/admin-meter-command-status.md`.

## In the admin screen

- Show the on/off buttons only when `data.data.disabled` is not `1`; show an "Enable" button instead when it is.
- Treat a 409 from turn on / turn off as "this meter is disabled": refresh the detail and show the Enable button.
- After any of the four calls, poll the detail until `command_status.latest.in_progress` is `false`.

## User app (socket)

Users turn meters on and off with the socket events `onn_device` / `off_device` (iotbridge).
For a disabled meter the hub now answers with:

```json
{ "event": "meter_disabled", "imei": "202011000690", "message": "This meter is disabled. It must be enabled before it can be turned on or off.", "device": {} }
```

and does not change the meter. The app should listen for `meter_disabled` and show the message.
