const {
  getSettings,
  getExclusions,
  getManualOverrides,
  getActiveSaleCycle,
  createSaleCycle,
  completeSaleCycle,
  addSaleCycleProduct,
  addSaleCycleVariant,
  getSaleCycleVariants,
  getManualOverrideById,
  getManualOverrideApplications,
  clearManualOverrideApplications,
  saveManualOverrideApplication,
  removeProductsFromActiveCycle,
  log,
  normalizeValue
} = require('./db');
const { fetchAllProducts, updateProductVariants } = require('./shopify');
const { parseMoney, formatMoney, randomBetween, shuffle, roundSalePrice, uniqueStrings } = require('./utils');

function productHasExistingSale(product) {
  return product.variants.nodes.some((variant) => {
    const compareAt = parseMoney(variant.compareAtPrice);
    const price = parseMoney(variant.price);
    return compareAt > price;
  });
}

function matchesScope(product, scopeType, rawValue) {
  const value = normalizeValue(rawValue);
  if (!value) return false;

  if (scopeType === 'product') {
    return normalizeValue(product.handle) === value;
  }

  if (scopeType === 'collection') {
    return product.collections.nodes.some((collection) => normalizeValue(collection.handle) === value);
  }

  if (scopeType === 'vendor') {
    return normalizeValue(product.vendor) === value;
  }

  if (scopeType === 'tag') {
    return (product.tags || []).some((tag) => normalizeValue(tag) === value);
  }

  if (scopeType === 'product_type') {
    return normalizeValue(product.productType) === value;
  }

  return false;
}

function buildProductSets(products, exclusions, manualOverrides) {
  const excludedProductIds = new Set();
  const manualProductIds = new Set();

  for (const product of products) {
    for (const exclusion of exclusions) {
      if (matchesScope(product, exclusion.scope_type, exclusion.value)) {
        excludedProductIds.add(product.id);
      }
    }

    for (const override of manualOverrides.filter((item) => item.active)) {
      if (matchesScope(product, override.scope_type, override.value)) {
        manualProductIds.add(product.id);
      }
    }
  }

  return { excludedProductIds, manualProductIds };
}

function computeTargetSelectionCount(settings, eligibleCount) {
  if (eligibleCount <= 0) return 0;
  if (settings.selectionMode === 'percent') {
    return Math.max(1, Math.min(eligibleCount, Math.round((eligibleCount * Number(settings.selectionValue)) / 100)));
  }
  return Math.max(1, Math.min(eligibleCount, Math.round(Number(settings.selectionValue))));
}

function computeAutoSalePrice(originalPrice, settings, forcedDiscount = null) {
  const min = Number(settings.minDiscountPercent);
  const max = Number(settings.maxDiscountPercent);
  const discount = forcedDiscount === null ? randomBetween(min, max) : Number(forcedDiscount);

  const raw = originalPrice * (1 - discount / 100);
  let rounded = roundSalePrice(raw, settings.roundMode);

  if (Number(settings.minPriceFloor) > 0) {
    rounded = Math.max(rounded, Number(settings.minPriceFloor));
  }

  if (rounded >= originalPrice) {
    rounded = Math.max(0, originalPrice - 0.01);
  }

  return {
    discount,
    salePrice: Number(formatMoney(rounded))
  };
}

async function resetAutoCycle(reason = 'manual-reset') {
  const active = getActiveSaleCycle();
  if (!active) {
    log('info', 'No active auto cycle to reset.');
    return { restoredProducts: 0, restoredVariants: 0 };
  }

  const variants = getSaleCycleVariants(active.id);
  const grouped = groupByProduct(variants, 'product_id');
  let restoredProducts = 0;
  let restoredVariants = 0;

  for (const [productId, rows] of grouped.entries()) {
    const updateRows = rows.map((row) => ({
      id: row.variant_id,
      price: row.original_price,
      compareAtPrice: row.original_compare_at_price || null
    }));

    await updateProductVariants(productId, updateRows);
    restoredProducts += 1;
    restoredVariants += updateRows.length;
  }

  completeSaleCycle(active.id, `reset:${reason}`);
  log('info', `Reset auto cycle ${active.id}. Restored ${restoredProducts} products / ${restoredVariants} variants.`);
  return { restoredProducts, restoredVariants };
}

async function runAutoCycle(reason = 'manual-run') {
  const settings = getSettings();
  const existing = getActiveSaleCycle();
  if (existing) {
    await resetAutoCycle('before-new-cycle');
  }

  const products = await fetchAllProducts();
  const exclusions = getExclusions();
  const manualOverrides = getManualOverrides();
  const { excludedProductIds, manualProductIds } = buildProductSets(products, exclusions, manualOverrides);

  const eligible = products.filter((product) => {
    if (!product.variants.nodes.length) return false;
    if (excludedProductIds.has(product.id)) return false;
    if (manualProductIds.has(product.id)) return false;
    if (productHasExistingSale(product)) return false;
    return true;
  });

  const pickCount = computeTargetSelectionCount(settings, eligible.length);
  const selected = shuffle(eligible).slice(0, pickCount);

  const saleCycleId = createSaleCycle({
    cycle_type: settings.frequency,
    schedule_reason: reason,
    status: 'active',
    started_at: new Date().toISOString(),
    selection_mode: settings.selectionMode,
    selection_value: settings.selectionValue,
    min_discount: settings.minDiscountPercent,
    max_discount: settings.maxDiscountPercent,
    notes: `Eligible: ${eligible.length}, selected: ${selected.length}`
  });

  let affectedProducts = 0;
  let affectedVariants = 0;

  for (const product of selected) {
    const applied = [];
    let productDiscount = null;

    for (const variant of product.variants.nodes) {
      const originalPrice = parseMoney(variant.price);
      if (originalPrice <= 0) continue;

      const computed = computeAutoSalePrice(originalPrice, settings, productDiscount);
      productDiscount = computed.discount;

      addSaleCycleVariant({
        sale_cycle_id: saleCycleId,
        product_id: product.id,
        product_title: product.title,
        variant_id: variant.id,
        variant_title: variant.title,
        original_price: formatMoney(originalPrice),
        original_compare_at_price: variant.compareAtPrice || null,
        sale_price: formatMoney(computed.salePrice)
      });

      applied.push({
        id: variant.id,
        price: formatMoney(computed.salePrice),
        compareAtPrice: formatMoney(originalPrice)
      });
    }

    if (!applied.length) continue;

    await updateProductVariants(product.id, applied);
    addSaleCycleProduct({
      sale_cycle_id: saleCycleId,
      product_id: product.id,
      product_title: product.title,
      applied_discount: Number(productDiscount || 0).toFixed(2),
      status: 'applied'
    });
    affectedProducts += 1;
    affectedVariants += applied.length;
  }

  log('info', `Auto cycle ${saleCycleId} applied to ${affectedProducts} products / ${affectedVariants} variants.`);
  return {
    saleCycleId,
    eligibleProducts: eligible.length,
    selectedProducts: selected.length,
    affectedProducts,
    affectedVariants
  };
}

async function applyManualOverride(overrideId) {
  const override = getManualOverrideById(overrideId);
  if (!override) {
    throw new Error('Manual override not found.');
  }
  if (!override.active) {
    throw new Error('Manual override is inactive.');
  }

  const products = await fetchAllProducts();
  const targeted = products.filter((product) => matchesScope(product, override.scope_type, override.value));
  const activeCycle = getActiveSaleCycle();

  if (activeCycle) {
    const activeVariants = getSaleCycleVariants(activeCycle.id);
    const overlappingProductIds = uniqueStrings(
      activeVariants
        .filter((row) => targeted.some((product) => product.id === row.product_id))
        .map((row) => row.product_id)
    );

    if (overlappingProductIds.length) {
      const grouped = groupByProduct(
        activeVariants.filter((row) => overlappingProductIds.includes(row.product_id)),
        'product_id'
      );

      for (const [productId, rows] of grouped.entries()) {
        await updateProductVariants(
          productId,
          rows.map((row) => ({
            id: row.variant_id,
            price: row.original_price,
            compareAtPrice: row.original_compare_at_price || null
          }))
        );
      }

      removeProductsFromActiveCycle(activeCycle.id, overlappingProductIds);
      log('info', `Restored ${overlappingProductIds.length} active-cycle products before applying manual override ${overrideId}.`);
    }
  }

  const previousApplications = getManualOverrideApplications(overrideId);
  if (previousApplications.length) {
    await restoreManualOverride(overrideId, false);
  }

  let affectedProducts = 0;
  let affectedVariants = 0;
  const appliedAt = new Date().toISOString();

  for (const product of targeted) {
    if (!product.variants.nodes.length) continue;

    const updates = [];
    for (const variant of product.variants.nodes) {
      const originalPrice = parseMoney(variant.price);
      if (originalPrice <= 0) continue;

      let salePrice = null;
      if (override.pricing_mode === 'fixed_price') {
        salePrice = Number(override.fixed_price || 0);
      } else if (override.pricing_mode === 'percent_off') {
        salePrice = originalPrice * (1 - Number(override.percent_off || 0) / 100);
      }

      salePrice = Number(formatMoney(roundSalePrice(salePrice, 'none')));
      if (salePrice <= 0 || salePrice >= originalPrice) continue;

      updates.push({
        id: variant.id,
        price: formatMoney(salePrice),
        compareAtPrice: formatMoney(originalPrice)
      });

      saveManualOverrideApplication({
        override_id: overrideId,
        product_id: product.id,
        product_title: product.title,
        variant_id: variant.id,
        variant_title: variant.title,
        original_price: formatMoney(originalPrice),
        original_compare_at_price: variant.compareAtPrice || null,
        applied_price: formatMoney(salePrice),
        applied_at: appliedAt
      });
    }

    if (!updates.length) continue;
    await updateProductVariants(product.id, updates);
    affectedProducts += 1;
    affectedVariants += updates.length;
  }

  log('info', `Manual override ${overrideId} applied to ${affectedProducts} products / ${affectedVariants} variants.`);
  return { affectedProducts, affectedVariants };
}

async function restoreManualOverride(overrideId, logRestore = true) {
  const applications = getManualOverrideApplications(overrideId);
  if (!applications.length) {
    return { restoredProducts: 0, restoredVariants: 0 };
  }

  const grouped = groupByProduct(applications, 'product_id');
  let restoredProducts = 0;
  let restoredVariants = 0;

  for (const [productId, rows] of grouped.entries()) {
    await updateProductVariants(
      productId,
      rows.map((row) => ({
        id: row.variant_id,
        price: row.original_price,
        compareAtPrice: row.original_compare_at_price || null
      }))
    );
    restoredProducts += 1;
    restoredVariants += rows.length;
  }

  clearManualOverrideApplications(overrideId);
  if (logRestore) {
    log('info', `Manual override ${overrideId} restored ${restoredProducts} products / ${restoredVariants} variants.`);
  }
  return { restoredProducts, restoredVariants };
}

function groupByProduct(rows, key) {
  const map = new Map();
  for (const row of rows) {
    const productId = row[key];
    if (!map.has(productId)) map.set(productId, []);
    map.get(productId).push(row);
  }
  return map;
}

module.exports = {
  runAutoCycle,
  resetAutoCycle,
  applyManualOverride,
  restoreManualOverride,
  matchesScope,
  productHasExistingSale,
  computeTargetSelectionCount
};
