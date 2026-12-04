# Admin device list and search: pagination

Two admin endpoints return pages of devices:

| Endpoint | What it returns |
|---|---|
| `GET /api/v2/admin/device/read` | All devices, optionally filtered |
| `GET /api/v2/admin/device/search` | Devices whose IMEI contains the search text, optionally filtered |

Both need the admin token: `Authorization: Bearer <token>` from `POST /api/v2/admin/login`.

## Query parameters

| Parameter | Endpoints | Meaning |
|---|---|---|
| `page` | both | Page number, starting at 1. Default 1. |
| `limit` | both | Devices per page. Default 20, maximum 200. |
| `q` | search | Text to find inside the IMEI, e.g. `0690`. |
| `imei` | search | Same as `q` (the old name, still accepted). |
| `merchant_id` | both | Only devices of this merchant. |
| `block_id` | both | Only devices in this block. |
| `device_type` | both | Only this device type, e.g. `1` for prepaid meters. |

Filters can be combined, e.g. a merchant's prepaid meters whose IMEI contains `0690`.
Results are always ordered by device id, oldest first, so pages don't shift between requests.

**Send `page` or `limit` to get a page.** If a request sends neither, the endpoint returns every
matching device in one response, as it did before. This keeps existing screens working; new code
should always send `page` and `limit`.

## Response

```json
{
  "success": true,
  "message": "successfull",
  "data": [ { "id": 21, "imei": "202011000690", "device_type": 1, "data": { }, "...": "..." } ],
  "pagination": {
    "page": 2,
    "limit": 20,
    "total": 45,
    "total_pages": 3,
    "has_next": true,
    "has_prev": true
  }
}
```

- `data` is the same device array as before; only `pagination` is new.
- `total` is the number of devices matching the filters, across all pages.
- Asking for a page past the end returns an empty `data` array; `pagination` still has the totals.
- On a database error the response is `400` with `success: false` and an empty `data` array.

## Examples

```
GET /api/v2/admin/device/read?page=1&limit=20
GET /api/v2/admin/device/read?page=2&limit=50&merchant_id=4&device_type=1
GET /api/v2/admin/device/search?q=0690&page=1&limit=20
GET /api/v2/admin/device/search?q=2020110&block_id=7&page=3&limit=20
```

## Using it from the admin front end

```js
const API = 'https://<your-api-host>/api/v2/admin';

// Fetch one page of devices. Pass `q` to search; leave it empty to list.
async function fetchDevices({ q = '', page = 1, limit = 20, filters = {} } = {}, token) {
  const params = new URLSearchParams({ page, limit, ...filters });
  let path = '/device/read';
  if (q.trim()) {
    path = '/device/search';
    params.set('q', q.trim());
  }

  const res = await fetch(`${API}${path}?${params}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = await res.json();
  if (!res.ok || !body.success) throw new Error(body.message || 'Could not load devices');
  return body; // { data, pagination }
}
```

A simple pager for a table:

```js
let state = { q: '', page: 1, limit: 20 };

async function load() {
  const { data, pagination } = await fetchDevices(state, adminToken);
  renderTable(data);
  pageLabel.textContent = `Page ${pagination.page} of ${pagination.total_pages} (${pagination.total} devices)`;
  prevButton.disabled = !pagination.has_prev;
  nextButton.disabled = !pagination.has_next;
}

prevButton.onclick = () => { state.page -= 1; load(); };
nextButton.onclick = () => { state.page += 1; load(); };

// Typing in the search box starts again at page 1. Wait for the user to pause
// so a request isn't sent on every key press.
let timer;
searchInput.oninput = (e) => {
  clearTimeout(timer);
  timer = setTimeout(() => { state = { ...state, q: e.target.value, page: 1 }; load(); }, 300);
};

load();
```

Rules worth keeping in the front end:

- Reset to page 1 whenever the search text or a filter changes; otherwise the old page number may be past the end.
- Use `has_next` / `has_prev` to enable the buttons instead of working it out yourself.
- If a delete leaves the current page empty and `page > 1`, load the previous page.

## Where it lives in the code

- `myplugins/pagination.js`: reads `page` and `limit`, runs the count and page query, builds `pagination`. Reuse it for other list endpoints with `Pagination.findPage(Model, { where, order }, req.query)`.
- `controllers/Admin/DeviceController.js`: `read` and `search` use it.
