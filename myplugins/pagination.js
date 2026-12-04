/*
 * Query-string pagination shared by list endpoints.
 *
 *   ?page=2&limit=20
 *
 * page starts at 1. limit defaults to DEFAULT_LIMIT and is capped at MAX_LIMIT.
 * If the request sends neither page nor limit, the endpoint returns every row
 * as it did before pagination existed (paginate = false), so older clients
 * keep working.
 */
var DEFAULT_LIMIT = 20;
var MAX_LIMIT = 200;

function toPositiveInt(value){
    var n = parseInt(value, 10);
    return Number.isInteger(n) && n > 0 ? n : null;
}

function parse(query){
    query = query || {};
    var paginate = query.page != null || query.limit != null;
    var page = toPositiveInt(query.page) || 1;
    var limit = Math.min(toPositiveInt(query.limit) || DEFAULT_LIMIT, MAX_LIMIT);
    return { paginate: paginate, page: page, limit: limit, offset: (page - 1) * limit };
}

// Metadata returned next to `data`.
function meta(total, params, returned){
    if(!params.paginate){
        return { page: 1, limit: returned, total: total, total_pages: 1, has_next: false, has_prev: false };
    }
    var totalPages = Math.max(1, Math.ceil(total / params.limit));
    return {
        page: params.page,
        limit: params.limit,
        total: total,
        total_pages: totalPages,
        has_next: params.page < totalPages,
        has_prev: params.page > 1,
    };
}

/*
 * Run a paginated findAll. `options` is a normal Sequelize findAll options
 * object; an `order` should be given so pages are stable.
 * Resolves to { rows, pagination }.
 */
async function findPage(Model, options, query){
    var params = parse(query);
    if(!params.paginate){
        var all = await Model.findAll(options);
        return { rows: all, pagination: meta(all.length, params, all.length) };
    }
    var result = await Model.findAndCountAll(Object.assign({}, options, {
        limit: params.limit,
        offset: params.offset,
        distinct: true,   // count devices, not joined rows, when includes are used
    }));
    return { rows: result.rows, pagination: meta(result.count, params, result.rows.length) };
}

// Escape % and _ so a search term is matched literally inside LIKE '%...%'.
function likeTerm(term){
    return '%' + String(term).replace(/[\\%_]/g, '\\$&') + '%';
}

module.exports = {
    DEFAULT_LIMIT: DEFAULT_LIMIT,
    MAX_LIMIT: MAX_LIMIT,
    parse: parse,
    meta: meta,
    findPage: findPage,
    likeTerm: likeTerm,
};
