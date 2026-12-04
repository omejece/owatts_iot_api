# Admin blocks: bulk delete and device counts

All endpoints use the admin token: header `Authorization: Bearer <token>`
(from `POST /api/v2/admin/login`).

## Delete many blocks at once

```http
POST /api/v2/admin/block/bulk_delete
Authorization: Bearer <token>
Content-Type: application/json

{ "ids": [12, 15, 18] }
```

`DELETE /api/v2/admin/block/bulk_delete` with the same body also works. `POST` is the safer
choice from browsers and proxies, some of which drop the body of a `DELETE` request.

- `ids`: block ids (numbers). `"12,15,18"` is accepted too. Duplicates are ignored.
- Up to 500 ids per request.
- **Blocks that still have devices are not deleted.** They come back in `skipped` with their
  device count. Move or delete those devices first, then delete the block. This stops devices
  being left attached to a block that no longer exists.
- Ids that don't exist come back in `not_found`.
- The deletes happen together in one database transaction.

Response:

```json
{
  "success": true,
  "message": "2 block(s) deleted, 1 skipped because they still have devices, 1 not found",
  "data": {
    "deleted": [15, 18],
    "skipped": [ { "id": 12, "name": "Block A", "reference": "6f0c…", "device_count": 3 } ],
    "not_found": [99]
  }
}
```

Errors:

| Status | Message | Why |
|---|---|---|
| 400 | `ids must be a non-empty list of block ids` | `ids` missing, empty, or contains something that isn't a whole number above 0 |
| 400 | `You can delete at most 500 blocks at once` | Too many ids |
| 400 | `Could not delete blocks` | Database error; nothing was deleted |
| 403 | `Forbidden` / `Invalid token` | Log in again |

A request is successful (`200`) even if some blocks were skipped or not found. Check `deleted`,
`skipped` and `not_found` and tell the user what happened, e.g. "2 deleted, 1 still has 3 devices".

## Device count on blocks

Every block returned by these endpoints now has `device_count`, the number of devices in it:

| Endpoint | Example |
|---|---|
| `GET /api/v2/admin/block/read` (optional `?merchant_id=`) | list of blocks |
| `GET /api/v2/admin/block/search?reference=&merchant=` | blocks whose reference contains the text |
| `GET /api/v2/admin/block/detail?reference=` | one block |

```json
{
  "success": true,
  "message": "successfull",
  "data": [
    { "id": 12, "name": "Block A", "reference": "6f0c…", "merchant_id": 4, "data": {}, "device_count": 3 },
    { "id": 15, "name": "Block B", "reference": "a91e…", "merchant_id": 4, "data": {}, "device_count": 0 }
  ]
}
```

A block with no devices has `device_count: 0`. In the admin screen you can use it to disable the
delete checkbox, or warn, for blocks that still have devices.

## Front end example

```js
async function deleteBlocks(ids, token) {
  const res = await fetch(`${API}/block/bulk_delete`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
  const body = await res.json();
  if (!res.ok || !body.success) throw new Error(body.message);
  return body.data; // { deleted, skipped, not_found }
}

const { deleted, skipped } = await deleteBlocks(selectedIds, adminToken);
removeRows(deleted);
skipped.forEach((b) => showWarning(`${b.name} still has ${b.device_count} device(s)`));
```
