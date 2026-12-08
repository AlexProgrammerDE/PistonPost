import { Number } from "effect"

function isValidXmlCharacter(character: string) {
  const codePoint = character.codePointAt(0)
  if (codePoint === undefined) return false
  return (
    codePoint === 0x09 ||
    codePoint === 0x0a ||
    codePoint === 0x0d ||
    Number.between(codePoint, { minimum: 0x20, maximum: 0xd7_ff }) ||
    Number.between(codePoint, { minimum: 0xe0_00, maximum: 0xff_fd }) ||
    Number.between(codePoint, { minimum: 0x1_00_00, maximum: 0x10_ff_ff })
  )
}

function removeInvalidXmlCharacters(value: string) {
  return Array.from(value, (character) => (isValidXmlCharacter(character) ? character : "")).join(
    "",
  )
}

/** Escapes text for XML 1.0 and drops characters that XML 1.0 does not allow. */
export function escapeXml(value: string) {
  return removeInvalidXmlCharacters(value.normalize("NFC"))
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
}
