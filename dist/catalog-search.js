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
    const compareFit = (a, b) => a.fitRank - b.fitRank || a.deliveryRank - b.deliveryRank;
    const compareMinimum = (a, b) => (a.minimum ?? Infinity) - (b.minimum ?? Infinity);
    for (const supplier of records) {
      const base = Object.hasOwn(supplier, "baseSupplier") ? supplier.baseSupplier : supplier;
      const variants = base ? [{ entry: base, offer: null }] : [];
      for (const offer of supplier.offers ?? []) {
        variants.push({ entry: {
          name: supplier.name, categories: [offer.category], products: [offer.product],
          deliveryCities: offer.city ? [offer.city] : [], minTonnes: offer.minTonnes
        }, offer });
      }
      const matches = [];
      for (const { entry, offer } of variants) {
        const categories = entry.categories ?? [];
        if (category && !categories.some(value => normalized(value) === normalized(category))) continue;
        const text = normalized([entry.name, ...categories, ...entry.products].join(" "));
        if (!tokens.every(token => text.includes(token))) continue;
        const match = assess(entry, city, volume);
        if (match.deliveryRank === 2 && !includeUnknown) continue;
        matches.push({ ...match, offer, minimum: entry.minTonnes });
      }
      if (!matches.length) continue;
      matches.sort(sort === "minimum" ? (a, b) => compareMinimum(a, b) || compareFit(a, b) : compareFit);
      const best = matches[0];
      const reasons = [...best.reasons];
      if (best.offer) reasons.unshift(`Предложение: ${best.offer.product}.`);
      results.push({ ...best, reasons, supplier, showBase: matches.some(match => !match.offer),
        offers: matches.flatMap(match => match.offer ? [match.offer] : []) });
    }
    return results.sort((a, b) => {
      const byName = collator.compare(a.supplier.name, b.supplier.name);
      if (sort === "name") return byName;
      if (sort === "minimum") {
        return compareMinimum(a, b) || byName;
      }
      return a.fitRank - b.fitRank || a.deliveryRank - b.deliveryRank || byName;
    });
  }

  return { findSuppliers };
})();

if (typeof module !== "undefined" && module.exports) module.exports = catalogSearch;
