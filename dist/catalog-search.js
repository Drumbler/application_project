"use strict";

const catalogSearch = (() => {
  const collator = new Intl.Collator("ru", { sensitivity: "base", numeric: true });
  const tonnes = new Intl.NumberFormat("ru", { maximumFractionDigits: 12 });

  function normalized(value) {
    return String(value ?? "").toLocaleLowerCase("ru").replaceAll("ё", "е").trim();
  }

  function assess(supplier, city, volume) {
    const reasons = [];
    const hasCity = Boolean(city);
    const direct = hasCity && supplier.deliveryCities?.some(item => normalized(item) === normalized(city));
    const deliveryRank = !hasCity || direct ? 0 : supplier.deliveryNationwide ? 1 : 2;
    if (hasCity) {
      if (direct) reasons.push(`Поставщик указывает доставку в выбранный город (${city}).`);
      else if (supplier.deliveryNationwide) reasons.push("Заявлена доставка по России. Маршрут в выбранный город уточните.");
      else reasons.push("Доставку в выбранный город нужно уточнить.");
    }

    const minimum = Number.isFinite(supplier.minTonnes) ? supplier.minTonnes : null;
    const hasVolume = Number.isFinite(volume) && volume > 0;
    const tooSmall = hasVolume && minimum !== null && volume < minimum;
    if (minimum === null) reasons.push("Минимальную партию нужно уточнить.");
    else if (tooSmall) reasons.push(`Минимум ${tonnes.format(minimum)} т превышает ваш объём.`);
    else if (hasVolume) reasons.push(`Ваш объём подходит по минимальной партии (${tonnes.format(minimum)} т).`);
    else reasons.push(`Минимальная партия — ${tonnes.format(minimum)} т.`);

    const unknown = deliveryRank === 2 || (hasVolume && minimum === null);
    return { supplier, reasons, deliveryRank, fitRank: tooSmall ? 2 : Number(unknown) };
  }

  function findSuppliers(records, filters = {}) {
    const { query = "", category = "", city = "", volume = null, includeUnknown = false, sort = "recommended" } = filters;
    const tokens = normalized(query).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const results = [];
    for (const supplier of records) {
      const categories = supplier.categories ?? [];
      if (category && !categories.includes(category)) continue;
      const searchText = normalized([supplier.name, ...categories, ...supplier.products].join(" "));
      if (!tokens.every(token => searchText.includes(token))) continue;
      const result = assess(supplier, city, volume);
      if (result.deliveryRank === 2 && !includeUnknown) continue;
      results.push(result);
    }
    return results.sort((a, b) => {
      const byName = collator.compare(a.supplier.name, b.supplier.name);
      if (sort === "name") return byName;
      if (sort === "minimum") {
        const minA = a.supplier.minTonnes ?? Infinity;
        const minB = b.supplier.minTonnes ?? Infinity;
        return (minA - minB) || byName;
      }
      return a.fitRank - b.fitRank || a.deliveryRank - b.deliveryRank || byName;
    });
  }

  return { findSuppliers };
})();

if (typeof module !== "undefined" && module.exports) module.exports = catalogSearch;
