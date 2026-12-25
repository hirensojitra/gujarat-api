/**
 * "column DIRECTION" for an ORDER BY. The column must be one of `allowed` (the
 * first is the default): sort choices come from the browser, and must never be
 * put into a query as they are.
 */
function orderBy({ sortBy, sortOrder } = {}, allowed = ["name", "id", "gu_name"], prefix = "") {
  const column = allowed.includes(sortBy) ? sortBy : allowed[0];
  const direction = String(sortOrder || "").toUpperCase() === "DESC" ? "DESC" : "ASC";
  return `${prefix}${column} ${direction}`;
}

module.exports = { orderBy };
