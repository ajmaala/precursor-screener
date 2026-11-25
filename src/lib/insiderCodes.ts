/** SEC Form 4 transaction codes — shared between InsiderActivityPanel and PriceChart's markers. */
export const insiderCodeLabels: Record<string, string> = {
  P: "Open-market buy",
  S: "Open-market sale",
  A: "Award/grant",
  M: "Option exercise",
  G: "Gift",
  D: "Sale to issuer",
  F: "Tax withholding",
  C: "Conversion",
};

export const insiderCodeColor: Record<string, string> = {
  P: "#22c55e", // open-market buy — strongest signal
  S: "#ef4444", // open-market sale
  A: "#a3a3a3", // award/grant — often routine, muted color
  M: "#a78bfa", // option exercise
  G: "#38bdf8",
  D: "#f97316",
  F: "#f97316",
  C: "#38bdf8",
};
