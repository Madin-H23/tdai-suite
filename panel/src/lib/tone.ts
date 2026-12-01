export function toneRing(tone: "good" | "bad" | "neutral") {
  return tone === "good" ? "ring-phos" : tone === "bad" ? "ring-alert" : "ring-line";
}
