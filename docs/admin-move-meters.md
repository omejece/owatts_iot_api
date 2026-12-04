# Admin: move meters to another block

```http
PUT /api/v2/admin/device/move_block
Authorization: Bearer <admin token>
Content-Type: application/json

{
  "imeis": "6125050001,6125050002,6125050003",
  "block_reference": "8a671baf-9ace-478b-83ac-7b94490817f1"
}
```

Moves every listed meter into the target block in one request. Each moved meter also takes the
merchant that owns the target block.

| Body field | Required | Meaning |
|---|---|---|
| `imeis` | yes | IMEIs separated by commas (`"a,b,c"`; spaces are fine). A JSON list `["a","b"]` also works. Up to 500. Duplicates are ignored. |
| `block_reference` | yes* | Reference of the block to move the meters **to** |
| `block_id` | yes* | Or the target block's id instead of `block_reference` |
| `from_block_reference` / `from_block_id` | no | Only move meters that are currently in this block. Use it so a mistyped IMEI from another block isn't moved by accident. |

\* send one of `block_reference` or `block_id`.

## Rules

- All moves are saved together in one database transaction.
- **The meter moves to the target block's merchant.** If the meter belonged to another merchant,
  its `merchant_id` changes to the merchant that owns the target block (`merchant_changed: true`).
  From then on, only the new merchant can see and control it. Its past readings, consumption
  and alarms stay recorded under the old merchant. If the target block has no merchant, the
  meter keeps its merchant.
- A meter is **skipped** (not moved) when:
  - it is already in the target block, or
  - `from_block_reference` was given and the meter is not in that block.
- IMEIs with no device are returned in `not_found`.
- Only the block and merchant change. The meter's settings, data, and on/off/disabled state stay as they are.

## Response

```json
{
  "success": true,
  "message": "2 meter(s) moved to Ikeja City Mall, 1 skipped, 1 not found",
  "data": {
    "target_block": { "id": 73, "name": "Ikeja City Mall", "reference": "fd31c466-…" },
    "moved": [
      { "imei": "202083000153", "from_block_id": 1, "to_block_id": 73, "from_merchant_id": 4, "to_merchant_id": 9, "merchant_changed": true },
      { "imei": "6125050004", "from_block_id": 5, "to_block_id": 73, "from_merchant_id": 9, "to_merchant_id": 9, "merchant_changed": false }
    ],
    "skipped": [
      { "imei": "202083000154", "reason": "already in the target block" }
    ],
    "not_found": ["9999"]
  }
}
```

The status is `200` even when some meters were skipped or not found, so check `moved`, `skipped`
and `not_found`.

## Errors

| Status | Message | Why |
|---|---|---|
| 400 | `imeis is required (comma-separated IMEIs)` | No IMEIs sent |
| 400 | `You can move at most 500 meters at once` | Too many IMEIs |
| 400 | `block_reference (target block) is required` | No target block sent |
| 400 | `Target block not found` | No block with that reference / id |
| 400 | `Source block (from_block_reference) not found` | Wrong `from_block_reference` |
| 400 | `Could not move meters` | Database error; nothing was moved |
| 403 | `Forbidden` / `Invalid token` | Log in again |

## Front end example

```js
async function moveMeters(token, imeiText, toBlockReference, fromBlockReference) {
  const res = await fetch(`${API}/device/move_block`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      imeis: imeiText,                       // e.g. text from a textarea: "6125050001, 6125050002"
      block_reference: toBlockReference,
      from_block_reference: fromBlockReference || undefined,
    }),
  });
  const body = await res.json();
  if (!res.ok || !body.success) throw new Error(body.message);
  return body.data; // { target_block, moved, skipped, not_found }
}
```
