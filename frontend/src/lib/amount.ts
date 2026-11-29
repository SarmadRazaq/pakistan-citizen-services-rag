// Table cells that hold a number or a money amount must not wrap ("PKR" / "1,150" on two lines).
const CURRENCY = String.raw`(?:PKR|Rs\.?|روپے)`;
const DIGIT = String.raw`[\d٠-٩۰-۹]`;
const AMOUNT = new RegExp(String.raw`^(?:${CURRENCY}\s*)?${DIGIT}[\d٠-٩۰-۹,٬.]*(?:\s*(?:${CURRENCY}|%))?$`, "i");
const MARKERS = /\[S\d+(?:\s*[,;]\s*S\d+)*\]/g;

/** True when the cell text is only a number or an amount, e.g. "1,150", "PKR 1,150", "Rs. 500", "12%". */
export function isAmountCell(text: string): boolean {
  // A citation marker such as [S1] after the amount does not make it text.
  return AMOUNT.test(text.replace(MARKERS, "").trim());
}
