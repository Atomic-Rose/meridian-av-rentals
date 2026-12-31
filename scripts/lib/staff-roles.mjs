/** @param {unknown} groups @returns {'coordinator'|'warehouse'|null} */
export function staffRole(groups) {
  if (!Array.isArray(groups) || !groups.every((group) => typeof group === "string")) return null;
  const coordinator = groups.includes("GG-Rental-Staff");
  const warehouse = groups.includes("GG-Warehouse");
  return coordinator === warehouse ? null : coordinator ? "coordinator" : "warehouse";
}
