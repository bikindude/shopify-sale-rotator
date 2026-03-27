function parseMoney(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

function formatMoney(value) {
  return Number(value).toFixed(2);
}

function randomBetween(min, max) {
  return Math.random() * (max - min) + min;
}

function shuffle(array) {
  const copy = [...array];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function roundSalePrice(price, mode) {
  if (mode === 'whole') {
    return Math.max(0, Math.round(price));
  }

  if (mode === 'x99') {
    const floored = Math.floor(price);
    const candidate = floored + 0.99;
    return candidate <= price ? candidate : Math.max(0, floored - 1 + 0.99);
  }

  return Math.round(price * 100) / 100;
}

function uniqueStrings(values) {
  return [...new Set(values.filter(Boolean))];
}

module.exports = {
  parseMoney,
  formatMoney,
  randomBetween,
  shuffle,
  roundSalePrice,
  uniqueStrings
};
