/** Keep original row labels separate from the import's durable row positions. */
function readImportRowNumbers(numbers, rowCount) {
  if (numbers === undefined) return undefined;
  if (!Array.isArray(numbers) || numbers.length !== rowCount || [...numbers].some((row, index) =>
    !Number.isSafeInteger(row) || row < 1 || (index > 0 && row <= numbers[index - 1]))) {
    throw Object.assign(new Error("Batch row_numbers must list one increasing positive source row number per row."), { statusCode: 400 });
  }
  return numbers.slice();
}

module.exports = { readImportRowNumbers };
