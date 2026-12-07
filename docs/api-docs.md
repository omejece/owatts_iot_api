# API documentation (Swagger / OpenAPI)

The whole API (admin and merchant, 135 endpoints) is described in OpenAPI 3.

## Open it in the browser

| What | URL |
|---|---|
| Interactive docs (Swagger UI) | `https://iot2.owattspay.net/api-docs` or `http://66.29.130.36:5016/api-docs` |
| Raw spec (JSON) | `.../api-docs/openapi.json` |

In Swagger UI:

1. Open **Admin: Auth → POST /api/v2/admin/login**, click **Try it out**, enter your email and password, **Execute**, and copy `data.token`.
2. Click **Authorize** (top right). Paste the token into **adminBearer**. For the merchant API, paste the merchant's API token into **merchantToken**.
3. Open any endpoint → **Try it out** → **Execute**. Each call also shows the matching `curl` command.

The tokens are kept when you reload the page. The admin token expires after 2 hours, so log in again when calls start returning 403.

Use the **Servers** dropdown to pick which server the calls go to. "This server" means the one serving the page.

## Use it in your own tools

- **Postman / Insomnia**: Import → Link → `https://iot2.owattspay.net/api-docs/openapi.json` (or import the file `docs/openapi.json`). You get a ready collection of every endpoint.
- **Generate a client**: e.g. `npx @openapitools/openapi-generator-cli generate -i https://iot2.owattspay.net/api-docs/openapi.json -g typescript-fetch -o ./iot2-client`.
- **Swagger Editor**: paste the JSON at https://editor.swagger.io.

## Keeping it up to date

The spec is written in `docs/openapi.js`. When you add or change a route in `routes/web.js` or `routes/api.js`:

1. Update `docs/openapi.js`.
2. Run `npm run openapi` to regenerate `docs/openapi.json`.
3. Commit both files.

To turn the docs page off on a server, set `API_DOCS=off` in `.env` and restart.
